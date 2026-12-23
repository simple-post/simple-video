import test from "node:test";
import assert from "node:assert/strict";
import { interiorDepth } from "../src/interior.js";
test("mixed samples are excluded on both sides without eroding the image border", () => {
  const alpha = Buffer.alloc(24 * 20),
    depth = Buffer.alloc(alpha.length, 110);
  for (let i = 0; i < alpha.length; i++) {
    const x = i % 24;
    if (x >= 12) alpha[i] = 255;
    if (x < 6) depth[i] = 21;
    if (x >= 18) depth[i] = 225;
  }
  assert.ok(interiorDepth(depth, alpha, 24, true).every((v) => v === 225));
  assert.ok(interiorDepth(depth, alpha, 24, false).every((v) => v === 21));
});
test("thin layers use nearest same-side samples, empty layers preserve depth", () => {
  const a = Buffer.alloc(25),
    d = Buffer.alloc(25, 1);
  a[0] = a[13] = 255;
  d[0] = 90;
  d[13] = 220;
  const out = interiorDepth(d, a, 5, true);
  assert.equal(out[0], 90);
  assert.equal(out[12], 220);
  assert.equal(out[20], 220);
  assert.deepEqual(interiorDepth(d, Buffer.alloc(25), 5, true), d);
});
