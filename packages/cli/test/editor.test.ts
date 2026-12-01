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
import { generateNarration } from "../src/narration.js";
import { captionOverlay } from "../src/render.js";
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
