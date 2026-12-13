import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import sharp from "sharp";
import {
  createShot,
  aspectRatios,
  videoDimensions,
  totalFrames,
  shotAtFrame,
  videoProjectSchema,
  type VideoProject,
} from "@simple-post/video-core";
import { command } from "../src/io.js";
import { generateNarration, speechModel } from "../src/narration.js";
import { captionOverlay, renderScene } from "../src/render.js";
import { template } from "../src/spec.js";
import { readRecipe } from "../src/project.js";

test("stable shot IDs, frame-exact cut boundaries and duplicate asset occurrences", () => {
  const a = createShot("s1", "same"),
    b = { ...createShot("s2", "same"), frames: 120 };
  const p: VideoProject = { schemaVersion: 1, name: "Cut", shots: [a, b] };
  assert.equal(totalFrames(p), 180);
  assert.equal(shotAtFrame(p, 59).shot.id, "s1");
  assert.deepEqual(shotAtFrame(p, 60), {
    index: 1,
    shot: b,
    start: 60,
    localFrame: 0,
  });
  assert.equal(
    videoProjectSchema.safeParse({ ...p, shots: [a, a] }).success,
    false,
  );
});

test("aspect presets are exact at both sizes and old drafts default to portrait", () => {
  assert.deepEqual(videoDimensions(undefined, "preview"), {
    width: 360,
    height: 640,
  });
  for (const aspect of aspectRatios) {
    const [w, h] = aspect.split(":").map(Number);
    for (const profile of ["preview", "export"] as const) {
      const size = videoDimensions(aspect, profile);
      assert.equal(size.width * h!, size.height * w!);
      assert.equal(
        Math.min(size.width, size.height),
        profile === "preview" ? 360 : 1080,
      );
      assert.equal((size.width % 2) + (size.height % 2), 0);
    }
  }
  const shot = createShot("s", "image");
  const project = { schemaVersion: 1, name: "Cut", shots: [shot] };
  assert.ok(videoProjectSchema.safeParse(project).success);
  assert.ok(
    !videoProjectSchema.safeParse({ ...project, aspectRatio: "5:0" }).success,
  );
  assert.ok(
    !videoProjectSchema.safeParse({
      ...project,
      shots: [{ ...shot, cropPosition: { x: 1.2, y: 0.5 } }],
    }).success,
  );
});

test("long editor captions wrap inside both edges of the vertical frame", async () => {
  for (const captionPosition of ["top", "bottom"] as const) {
    const png = await captionOverlay(
      {
        id: "s",
        layout: "full",
        assets: ["image"],
        duration: 1,
        caption: "WWWW".repeat(75),
        captionPosition,
      },
      360,
      640,
    );
    const rows = await sharp(png).extractChannel("alpha").raw().toBuffer();
    const visible = [...rows.keys()].filter((i) => rows[i]! > 0);
    assert.ok(visible.length);
    assert.ok(visible[0]! >= 360 * 60);
    assert.ok(visible.at(-1)! < 360 * 580);
    const text = await sharp(png).removeAlpha().raw().toBuffer();
    assert.ok(
      text.some((v) => v > 200),
      "caption text must be visible",
    );
  }
});

test("positioned caption presets produce distinct overlays and keep the old default", async () => {
  const shot = createShot("s", "image");
  const scene = {
    id: shot.id,
    layout: "full" as const,
    assets: [shot.assetId],
    duration: 1,
    caption: "An afternoon outside",
    captionPosition: "bottom" as const,
  };
  const rendered = await Promise.all(
    (["band", "outline", "card", "title"] as const).map(
      async (captionStyle) => {
        assert.ok(
          videoProjectSchema.safeParse({
            schemaVersion: 1,
            name: "Cut",
            shots: [{ ...shot, captionStyle }],
          }).success,
        );
        return captionOverlay({ ...scene, captionStyle }, 360, 640);
      },
    ),
  );
  assert.equal(
    new Set(rendered.map((overlay) => overlay.toString("base64"))).size,
    4,
  );
  assert.deepEqual(rendered[0], await captionOverlay(scene, 360, 640));

  const [outlined, card, title] = await Promise.all(
    rendered
      .slice(1)
      .map((overlay) => sharp(overlay).ensureAlpha().raw().toBuffer()),
  );
  for (const [pixels, color] of [
    [outlined!, [255, 255, 255]],
    [card!, [255, 241, 216]],
    [title!, [255, 244, 223]],
  ] as const) {
    assert.ok(
      pixels.some(
        (red, index) =>
          index % 4 === 0 &&
          red === color[0] &&
          pixels[index + 1] === color[1] &&
          pixels[index + 2] === color[2] &&
          pixels[index + 3] === 255,
      ),
    );
  }
});

test("narration requests one audio response, assembles PCM WAV, and rejects incomplete takes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-speech-"));
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-test";
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(async () => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    await new Promise<void>((r) => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  });
  const addr = server.address();
  assert.ok(typeof addr === "object" && addr);
  const connect = () => new WebSocket("ws://127.0.0.1:" + addr.port);
  let completed = true;
  server.on("connection", (s) =>
    s.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      assert.equal(msg.response.audio.output.voice, "marin");
      assert.equal(msg.response.input[0].content[0].text, "Hello");
      const samples = Buffer.alloc(2400, 1);
      s.send(
        JSON.stringify({
          type: "response.output_audio.delta",
          delta: samples.toString("base64"),
        }),
      );
      s.send(
        JSON.stringify({
          type: "response.done",
          response: { status: completed ? "completed" : "incomplete" },
        }),
      );
    }),
  );
  const speech = { text: "Hello", voice: "marin" as const };
  const wav = await generateNarration(speech, connect);
  assert.equal(wav.readUInt32LE(40), 2400);
  assert.equal(wav.readUInt32LE(24), 24000);
  const audio = join(dir, "voice.wav");
  await writeFile(audio, wav);
  const info = await command("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_name",
    "-of",
    "csv=p=0",
    audio,
  ]);
  assert.match(info, /pcm_s16le/);
  completed = false;
  await assert.rejects(generateNarration(speech, connect), /complete audio/);
});

test("narration uses full Realtime and stops with RangeError past maxSeconds", async (t) => {
  assert.equal(speechModel, "gpt-realtime-2.1");
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-test";
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const addr = server.address();
  assert.ok(typeof addr === "object" && addr);
  let terminated = false;
  const connect = () => {
    const socket = new WebSocket("ws://127.0.0.1:" + addr.port);
    const originalTerminate = socket.terminate.bind(socket);
    socket.terminate = () => {
      terminated = true;
      originalTerminate();
    };
    return socket;
  };
  server.on("connection", (s) =>
    s.on("message", () => {
      s.send(
        JSON.stringify({
          type: "response.output_audio.delta",
          delta: Buffer.alloc(48_002).toString("base64"),
        }),
      );
    }),
  );
  await assert.rejects(
    generateNarration({ text: "Hello.", voice: "marin" }, connect, 1),
    RangeError,
  );
  assert.equal(terminated, true);
});

test("CPU parallax composes camera zoom and pan moves", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-cpu-camera-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const photo = join(root, "photo.png");
  const depthPng = await sharp({
    create: { width: 120, height: 120, channels: 3, background: "#808080" },
  })
    .png()
    .toBuffer();
  await sharp(
    Buffer.from(
      '<svg width="120" height="120"><rect width="120" height="120" fill="#102030"/><rect x="40" y="40" width="40" height="40" fill="#ffffff"/></svg>',
    ),
  )
    .png()
    .toFile(photo);
  const spec = template("story");
  spec.video = {
    ...spec.video,
    width: 120,
    height: 120,
    fps: 30,
    motion: "parallax",
    parallaxEngine: "cpu",
    parallaxStrength: 0.04,
  };
  const clip = await renderScene(
    {
      id: "cpu-cam",
      assets: ["photo"],
      layout: "full",
      duration: 0.5,
      caption: "",
      captionPosition: "bottom",
      panDirection: 1,
      camera: { zoom: 0.25, panX: 0.1, panY: 0 },
    },
    { photo },
    spec,
    root,
    async () => depthPng,
  );
  const info = JSON.parse(
    await command("ffprobe", [
      "-v",
      "error",
      "-show_streams",
      "-of",
      "json",
      clip,
    ]),
  );
  assert.equal(info.streams[0].width, 120);
  assert.equal(info.streams[0].height, 120);
  assert.equal(Number(info.streams[0].nb_frames), 15);
});

test("an agent image initializes and renders a narrated legacy recipe with no API credential", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-agent-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const img = join(dir, "agent.png"),
    wav = join(dir, "voice.wav"),
    folder = join(dir, "project");
  await sharp({
    create: { width: 80, height: 100, channels: 3, background: "#225577" },
  })
    .png()
    .toFile(img);
  await command("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=660:duration=1",
    wav,
  ]);
  const cli = (args: string[]) =>
    command(
      process.execPath,
      [resolve("bin/run.js"), ...args, "--json", "--no-input"],
      60000,
      { OPENAI_API_KEY: "", SIMPLE_VIDEO_CONFIG_DIR: join(dir, "no-key") },
    );
  await cli([
    "init",
    folder,
    "--agent-image",
    img,
    "--voiceover",
    wav,
    "--duration",
    "2",
  ]);
  const plan = JSON.parse(await cli(["--project", folder, "plan"])).data;
  assert.equal(plan.paidImageRequests, 0);
  assert.equal(plan.imageOrigin, "agent");
  assert.match(plan.caption, /AI-generated/);
  const path = join(folder, "simple-video.json");
  const spec = await readRecipe(path);
  spec.video = { ...spec.video, motion: "static", width: 180, height: 320 };
  await writeFile(path, JSON.stringify(spec));
  const run = JSON.parse(
    await cli([
      "--project",
      folder,
      "create",
      "--id",
      "take",
      "--output",
      join(dir, "out"),
    ]),
  ).data;
  assert.equal(run.requests, 0);
  assert.equal(run.report.frames, 60);
  assert.ok((await readFile(run.export.video)).length);
  const pcm = await import("node:child_process").then(({ execFileSync }) =>
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-i",
      run.export.video,
      "-map",
      "0:a",
      "-f",
      "s16le",
      "-",
    ]),
  );
  assert.ok(
    pcm.some((b) => b !== 0),
    "output must contain audible voiceover",
  );
  const planned = JSON.parse(
    await cli([
      "narrate",
      "--text",
      "Hello",
      "--output",
      join(dir, "unused.wav"),
    ]),
  ).data;
  assert.equal(planned.executed, false);
});

test("flat camera moves render the selected travel and zoom without depth, and reuse finished shots", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-camera-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "marker.png");
  await sharp(
    Buffer.from(
      '<svg width="360" height="360"><rect width="360" height="360" fill="black"/><rect x="150" y="150" width="60" height="60" fill="white"/></svg>',
    ),
  )
    .png()
    .toFile(file);
  const { renderProject } = await import("../src/composition.js");
  const { execFileSync } = await import("node:child_process");
  const stages: string[] = [];
  const shot = {
    ...createShot("test", "photo"),
    frames: 15,
    direction: "still" as const,
  };
  const measure = async (
    motion: Partial<typeof shot>,
    profile: "preview" | "export" = "preview",
  ) => {
    const result = await renderProject(
      {
        schemaVersion: 1,
        name: "Motion",
        aspectRatio: "1:1",
        shots: [{ ...shot, ...motion }],
      },
      {
        root,
        profile,
        files: { photo: file },
        onStage: (stage) => stages.push(stage),
      },
    );
    try {
      assert.equal(result.report.frames, 15);
      const bytes = execFileSync("ffmpeg", [
        "-v",
        "error",
        "-i",
        result.output,
        "-vf",
        "select='eq(n,0)+eq(n,14)',scale=120:120,format=gray",
        "-fps_mode",
        "vfr",
        "-f",
        "rawvideo",
        "-",
      ]);
      assert.equal(bytes.length, 2 * 120 * 120);
      function bounds(frame: number) {
        let left = 120,
          right = 0,
          top = 120,
          bottom = 0;
        for (let y = 0; y < 120; y++)
          for (let x = 0; x < 120; x++) {
            if (bytes[(frame * 120 + y) * 120 + x]! <= 128) continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        assert.ok(right > left && bottom > top);
        return {
          x: (left + right) / 2,
          y: (top + bottom) / 2,
          width: right - left + 1,
        };
      }
      const first = bounds(0),
        last = bounds(1);
      return {
        dx: last.x - first.x,
        dy: last.y - first.y,
        growth: last.width / first.width,
      };
    } finally {
      await result.dispose();
    }
  };
  const pan = await measure({ pan: { direction: "right", amount: 0.2 } });
  assert.ok(
    Math.abs(pan.dx + 24) <= 1 &&
      Math.abs(pan.dy) <= 1 &&
      Math.abs(pan.growth - 1) < 0.05,
    JSON.stringify(pan),
  );
  const zoom = await measure({ zoom: { direction: "in", amount: 0.5 } });
  assert.ok(
    Math.abs(zoom.dx) <= 1 && Math.abs(zoom.dy) <= 1 && zoom.growth > 1.4,
  );
  const move = {
    zoom: { direction: "out", amount: 0.4 },
    pan: { direction: "up", amount: 0.15 },
  } as const;
  const combined = await measure(move);
  assert.ok(combined.growth < 0.8 && Math.abs(combined.dy - 18) <= 1);
  const exported = await measure(move, "export");
  assert.ok(
    Math.abs(exported.dy - combined.dy) <= 1 &&
      Math.abs(exported.growth - combined.growth) < 0.07,
  );
  assert.ok(
    stages.includes("Rendering pan") &&
      stages.includes("Rendering zoom") &&
      stages.includes("Rendering zoom and pan"),
  );
  assert.ok(stages.every((s) => !/depth|parallax/i.test(s)));
  stages.length = 0;
  await measure(move);
  assert.ok(stages.includes("Reusing rendered shot"));
});

test("depth progress distinguishes first inference from a cached map", async (t) => {
  const { depthMap } = await import("../src/depth.js");
  const root = await mkdtemp(join(tmpdir(), "simple-video-depth-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = Buffer.from("fixture");
  const stages: string[] = [];
  let estimates = 0;
  const estimate = async () => {
    estimates++;
    return Buffer.from("depth fixture");
  };
  for (let i = 0; i < 2; i++)
    await depthMap(image, root, estimate, (s) => stages.push(s));
  assert.equal(estimates, 1);
  assert.deepEqual(stages, [
    "Estimating the photo’s depth map",
    "Reusing saved depth map",
  ]);
});
