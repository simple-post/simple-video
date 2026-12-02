import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const tarball = process.argv[2];
if (!tarball)
  throw Error(
    "Usage: node scripts/smoke-package.mjs /absolute/path/to/package.tgz",
  );
const expected = JSON.parse(
  readFileSync(
    new URL("../packages/cli/package.json", import.meta.url),
    "utf8",
  ),
);
const directory = mkdtempSync(join(tmpdir(), "simple-video-package-"));
const env = {
  ...process.env,
  OPENAI_API_KEY: "",
  ONNXRUNTIME_NODE_INSTALL: "skip",
  SIMPLE_VIDEO_HOME: join(directory, "runtime"),
  SIMPLE_VIDEO_CONFIG_DIR: join(directory, "config"),
  npm_config_cache: join(directory, "npm-cache"),
};
try {
  const prefix = join(directory, "install");
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      prefix,
      "--ignore-scripts",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      ...process.argv.slice(3).map((file) => resolve(file)),
      resolve(tarball),
    ],
    { env, stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 },
  );
  const installedRoot = join(prefix, "node_modules", expected.name);
  const installed = JSON.parse(
    readFileSync(join(installedRoot, "package.json"), "utf8"),
  );
  assert.equal(installed.name, expected.name);
  assert.equal(installed.version, expected.version);
  if (process.argv.length >= 5) {
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import assert from "node:assert/strict";
      import {createShot, totalFrames} from "@simple-post/video-core";
      import {VideoEditor, VideoPlayer} from "@simple-post/video-editor";
      import {createElement} from "react";
      import {renderToString} from "react-dom/server";
      const shot=createShot("s1","photo");
      const value={schemaVersion:1,name:"Test cut",shots:[shot]};
      assert.equal(totalFrames(value),60);
      assert.match(renderToString(createElement(VideoEditor,{value,assets:{},host:{},onChange(){}})), /Storyboard/);
      assert.equal(typeof VideoPlayer,"function");
      await import("@simple-post/video/renderer");
    `,
      ],
      { env, cwd: prefix },
    );
  }
  const binary = join(installedRoot, "bin", "run.js");
  const invoke = (args) =>
    execFileSync(process.execPath, [binary, ...args], {
      env,
      cwd: directory,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      encoding: "utf8",
    });
  assert.equal(invoke(["--version"]).trim(), expected.version);
  const described = join(directory, "described");
  const prompt = "A red fox sleeping on a mossy log beside a mountain lake";
  invoke(["init", described, "--prompt", prompt]);
  const preview = JSON.parse(
    invoke(["--project", described, "plan", "--json", "--no-input"]),
  );
  assert.equal(preview.data.descriptions[0].prompt, prompt);
  assert.equal(preview.data.paidImageRequests, 1);
  assert.equal(
    JSON.parse(invoke(["auth", "status", "--json", "--no-input"])).data
      .configured,
    false,
  );
  const fixture = join(directory, "fixture");
  invoke(["init", fixture, "--local"]);
  const project = join(directory, "project");
  const photo = join(fixture, "photos", "loop.png");
  invoke(["init", project, "--agent-image", photo]);
  const plan = JSON.parse(
    invoke(["--project", project, "plan", "--json", "--no-input"]),
  ).data;
  assert.equal(plan.imageOrigin, "agent");
  assert.equal(plan.paidImageRequests, 0);
  const recipeFile = join(project, "simple-video.json");
  const recipe = JSON.parse(readFileSync(recipeFile, "utf8"));
  recipe.video = {
    ...recipe.video,
    width: 180,
    height: 320,
    fps: 24,
    motion: "static",
  };
  recipe.duration = 2;
  writeFileSync(recipeFile, JSON.stringify(recipe));
  const created = JSON.parse(
    invoke([
      "--project",
      project,
      "create",
      "--id",
      "package-smoke",
      "--output",
      join(directory, "review"),
      "--quiet",
    ]),
  );
  assert.equal(created.data.status, "ready");
  assert.equal(created.data.requests, 0);
  assert.equal(created.data.report.frames, 48);
  assert.equal(created.data.export.published, false);
  assert.ok(existsSync(created.data.export.video));
  assert.ok(existsSync(created.data.contactSheet));
  const music = JSON.parse(
    invoke([
      "music",
      "playful",
      "--output",
      "playful.wav",
      "--json",
      "--no-input",
    ]),
  ).data;
  const cut = {
    name: "Agent cut",
    schemaVersion: 1,
    aspectRatio: "1:1",
    shots: [
      {
        id: "s1",
        assetId: "photo",
        frames: 30,
        direction: "still",
        intensity: 0.1,
        zoom: { direction: "in", amount: 0.12 },
        pan: { direction: "right", amount: 0.08 },
        fit: "cover",
        cropPosition: { x: 0.8, y: 0.3 },
        caption: "First shot",
        captionPosition: "top",
      },
    ],
    music: {
      assetId: "music",
      startSeconds: 2,
      gainDb: -6,
      credit: music.credit,
    },
  };
  writeFileSync(
    join(directory, "cut.json"),
    JSON.stringify({ project: cut, files: { photo, music: music.output } }),
  );
  const composition = JSON.parse(
    invoke([
      "compose",
      "cut.json",
      "--preview",
      "--output",
      "cut.mp4",
      "--json",
      "--no-input",
    ]),
  ).data;
  assert.equal(composition.report.frames, 30);
  assert.equal(composition.paidRequests, 0);
  assert.deepEqual(composition.credits, ["Playful · Simple Video"]);
  assert.ok(existsSync(composition.output));
  assert.match(invoke(["skill", "--print"]), /name: simple-video/);
  invoke(["skill", "--output", join(directory, "agent-skill")]);
  assert.ok(existsSync(join(directory, "agent-skill", "SKILL.md")));
  console.log(
    JSON.stringify({
      package: installed.name,
      version: installed.version,
      installedCli: true,
      localRender: true,
      skillExport: true,
      paidRequests: 0,
    }),
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
