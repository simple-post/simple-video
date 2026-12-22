import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createShot, shotSchema } from "@simple-post/video-core";
import { expandMask, refineMask, layerAtlas } from "../src/lama.js";
import { decodeLayers, layeredFrame } from "../src/layers.js";
import { setup } from "../src/runtime.js";

test("LaMa is opt-in and its setup needs explicit approval", async () => {
  const shot = createShot("s", "asset");
  assert.equal(shotSchema.parse(shot).lama, undefined);
  assert.equal(shotSchema.parse({ ...shot, lama: true }).lama, true);
  const plan = await setup({ lamaOnly: true, dryRun: true });
  assert.equal(plan.executed, false);
  assert.equal(plan.packages.length, 0);
  await assert.rejects(setup({ lamaOnly: true }), /approval/);
});
test("color-guided edges keep the repair mask wider than the foreground", async () => {
  const d = Buffer.alloc(32 * 32),
    rgb = Buffer.alloc(d.length * 3);
  for (let i = 0; i < d.length; i++)
    if (i % 32 >= 16) {
      d[i] = 255;
      rgb[i * 3] = 255;
    }
  const mask = refineMask(rgb, d, 32, 32);
  assert.equal(mask[16 * 32 + 15], 255);
  assert.equal(mask[16 * 32 + 10], 0);
  const expanded = await expandMask(mask, 32, 32);
  assert.equal(expanded[16 * 32 + 13], 255);
  assert.equal(expanded[16 * 32 + 3], 0);
});
test("flat scenes skip inference, preserve color and cache one reusable atlas", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "sv-layer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const photo = await sharp({
    create: { width: 32, height: 24, channels: 3, background: "#cc2211" },
  })
    .png()
    .toBuffer();
  const atlas = await layerAtlas(photo, photo, root);
  const messages: string[] = [];
  assert.deepEqual(
    await layerAtlas(photo, photo, root, (s) => messages.push(s)),
    atlas,
  );
  assert.deepEqual(messages, ["Reusing LaMa layers"]);
  const layers = await decodeLayers(atlas, 32, 24, "cover");
  assert.deepEqual([...layers.background.subarray(0, 3)], [204, 34, 17]);
  assert.equal(layers.control[2], 0);
});
test("moving an opaque foreground reveals the repaired surface only behind it", () => {
  const width = 80,
    height = 80,
    rgb = Buffer.alloc(width * height * 3),
    control = Buffer.alloc(rgb.length),
    background = Buffer.alloc(rgb.length);
  for (let i = 0; i < width * height; i++) {
    const front = i % width >= 40;
    control[3 * i] = 255;
    control[3 * i + 1] = 76;
    control[3 * i + 2] = front ? 255 : 0;
    rgb[3 * i + (front ? 0 : 1)] = 255;
    background[3 * i + 2] = 255;
  }
  const frame = layeredFrame(
    { width, height, rgb, depth: Buffer.alloc(0) },
    { control, background, travelHeight: height },
    0,
    0.5,
    1,
    "pan",
    1,
  );
  assert.equal(frame[3 * 40 + 2], 255);
  assert.equal(frame[3 * 30 + 1], 255);
  assert.equal(frame[3 * 50], 255);
});
