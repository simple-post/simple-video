import { interiorDepth } from "./interior.js";
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomic, hash, cliCommand } from "./io.js";
import { runtimePaths } from "./runtime.js";
import type { InferenceSession } from "onnxruntime-node";

export const LAMA_VERSION = "lama-edges-v4";
const digest =
  "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6";
const size = 512;
const modelPath = () => join(runtimePaths().models, "lama", digest + ".onnx");
export async function installLama() {
  const path = modelPath();
  if (
    await readFile(path).then(
      (bytes) => hash(bytes) === digest,
      () => false,
    )
  )
    return;
  const response = await fetch(
    "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx",
    { signal: AbortSignal.timeout(300000) },
  );
  if (!response.ok)
    throw Error("LaMa download failed (HTTP " + response.status + ")");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== digest) throw Error("LaMa model checksum mismatch");
  await atomic(path, bytes);
}
let session: Promise<InferenceSession> | undefined;
export async function loadLama() {
  return (session ??= (async () => {
    const bytes = await readFile(modelPath()).catch(() => null);
    if (!bytes || hash(bytes) !== digest)
      throw Error(
        "Set up the verified LaMa weights first with " +
          cliCommand("setup --lama-only"),
      );
    const ort = await import("onnxruntime-node");
    return ort.InferenceSession.create(bytes, {
      executionProviders: ["cpu"],
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    });
  })().catch((e) => {
    session = undefined;
    throw e;
  }));
}

// Split the depth histogram at the largest between-class variance.
function split(depth: Buffer) {
  const histogram = new Int32Array(256);
  let sum = 0;
  for (const d of depth) {
    histogram[d]!++;
    sum += d;
  }
  let count = 0,
    left = 0,
    best = 0,
    threshold = 255;
  for (let d = 0; d < 255; d++) {
    count += histogram[d]!;
    left += d * histogram[d]!;
    const rest = depth.length - count;
    if (!count || !rest) continue;
    const score = count * rest * (left / count - (sum - left) / rest) ** 2;
    if (score > best) {
      best = score;
      threshold = Math.round((left / count + (sum - left) / rest) / 2);
    }
  }
  return threshold;
}

// Refine uncertain pixels by voting with nearby pixels of similar color.
// The extra foreground pixel protects antialiased edges from color leakage.
export function refineMask(rgb: Buffer, depth: Buffer, w: number, h: number) {
  const threshold = split(depth),
    mask = Buffer.alloc(w * h),
    wide = Buffer.alloc(w * h);
  if (threshold === 255) return mask;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let near = 0,
        total = 0;
      for (let yy = Math.max(0, y - 6); yy <= Math.min(h - 1, y + 6); yy += 2)
        for (
          let xx = Math.max(0, x - 6);
          xx <= Math.min(w - 1, x + 6);
          xx += 2
        ) {
          const j = yy * w + xx;
          const distance =
            Math.abs(rgb[3 * i]! - rgb[3 * j]!) +
            Math.abs(rgb[3 * i + 1]! - rgb[3 * j + 1]!) +
            Math.abs(rgb[3 * i + 2]! - rgb[3 * j + 2]!);
          const weight = 1 / (1 + (distance / 42) ** 2);
          total += weight;
          if (depth[j]! >= threshold) near += weight;
        }
      mask[i] = near > total * 0.48 ? 255 : 0;
    }
  for (let i = 0; i < mask.length; i++)
    wide[i] = Math.max(
      mask[i]!,
      i % w ? mask[i - 1]! : 0,
      i % w < w - 1 ? mask[i + 1]! : 0,
      mask[i - w] ?? 0,
      mask[i + w] ?? 0,
    );
  return wide;
}

// Extend the depth on each side of the silhouette independently. A breadth-first
// pass avoids mixing foreground depth into the reconstructed background.
function extend(d: Buffer, mask: Buffer, w: number, value: number) {
  const out = Buffer.from(d),
    seen = Buffer.alloc(d.length),
    queue = new Int32Array(d.length);
  let head = 0,
    tail = 0;
  for (let i = 0; i < d.length; i++)
    if (mask[i] === value) {
      queue[tail++] = i;
      seen[i] = 1;
    }
  function visit(i: number, j: number) {
    if (!seen[j]) {
      seen[j] = 1;
      out[j] = out[i]!;
      queue[tail++] = j;
    }
  }
  while (head < tail) {
    const i = queue[head++]!;
    if (i % w) visit(i, i - 1);
    if (i % w < w - 1) visit(i, i + 1);
    if (i >= w) visit(i, i - w);
    if (i + w < d.length) visit(i, i + w);
  }
  return out;
}

// Sharp treats black as foreground. Erosion grows the white repair area.
export function expandMask(mask: Buffer, width: number, height: number) {
  return sharp(mask, { raw: { width, height, channels: 1 } })
    .greyscale()
    .erode(4)
    .raw()
    .toBuffer();
}
async function repair(
  rgb: Buffer,
  mask: Buffer,
  w: number,
  h: number,
  stage?: (message: string) => void,
) {
  const model = await loadLama();
  const { Tensor } = await import("onnxruntime-node");
  const result = Buffer.from(rgb),
    n = size * size;
  // Overlapping native-scale tiles. Blend their predictions across seams.
  const xs = w > size ? [0, w - size] : [0],
    ys = h > size ? [0, h - size] : [0];
  const sums = new Float32Array(rgb.length),
    weights = new Float32Array(mask.length);
  const weight = (x: number, length: number, start: number) =>
    length <= size
      ? 1
      : start === 0
        ? Math.min(1, (size - x) / (2 * size - length))
        : Math.min(1, (x + 1) / (2 * size - length));
  let tile = 0;
  for (const top of ys)
    for (const left of xs) {
      stage?.(
        "Repairing background with LaMa · " +
          ++tile +
          " / " +
          xs.length * ys.length,
      );
      const image = new Float32Array(3 * n),
        m = new Float32Array(n);
      let missing = 0;
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const j = y * size + x,
            i = Math.min(top + y, h - 1) * w + Math.min(left + x, w - 1);
          for (let c = 0; c < 3; c++) image[c * n + j] = rgb[3 * i + c]! / 255;
          if (mask[i]) {
            m[j] = 1;
            missing++;
          }
        }
      if (!missing) continue;
      if (missing === n) continue; // This tile is entirely hidden and has no context.
      const outputs = await model.run({
        image: new Tensor("float32", image, [1, 3, size, size]),
        mask: new Tensor("float32", m, [1, 1, size, size]),
      });
      const data = outputs.output!.data as Float32Array;
      for (let y = 0; y < Math.min(h, size); y++)
        for (let x = 0; x < Math.min(w, size); x++) {
          const i = (y + top) * w + left + x;
          if (!mask[i]) continue;
          const factor = weight(x, w, left) * weight(y, h, top);
          weights[i]! += factor;
          for (let c = 0; c < 3; c++)
            sums[3 * i + c]! += factor * data[c * n + y * size + x]!;
        }
      for (const tensor of Object.values(outputs)) tensor.dispose();
    }
  for (let i = 0; i < rgb.length; i++)
    if (weights[Math.floor(i / 3)])
      result[i] = Math.max(
        0,
        Math.min(255, Math.round(sums[i]! / weights[Math.floor(i / 3)]!)),
      );
  return result;
}

// Atlas: left RGB = near depth, far depth, foreground coverage. Right RGB =
// reconstructed background. Original full resolution color stays on the client.
export async function layerAtlas(
  photo: Buffer,
  map: Buffer,
  root: string,
  stage?: (message: string) => void,
) {
  const file = join(
    root,
    "layers",
    hash(LAMA_VERSION + hash(photo) + hash(map)) + ".png",
  );
  const saved = await readFile(file).catch(() => null);
  if (saved) {
    stage?.("Reusing LaMa layers");
    return saved;
  }
  stage?.("Refining foreground edges");
  const {
    data: rgb,
    info: { width: w, height: h },
  } = await sharp(photo)
    .resize(960, 960, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const depth = await sharp(map)
    .resize(w, h, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer();
  const mask = refineMask(rgb, depth, w, h);
  const raw = { width: w, height: h, channels: 1 as const };
  const gray = (data: Buffer) => sharp(data, { raw }).greyscale();
  const a = await gray(mask).blur(0.6).raw().toBuffer();
  const smooth = async (foreground: boolean) => {
    const initial = await gray(extend(depth, mask, w, foreground ? 255 : 0))
      .blur(4)
      .raw()
      .toBuffer();
    return gray(interiorDepth(initial, a, w, foreground))
      .blur(10)
      .raw()
      .toBuffer();
  };
  const [fg, bg, expanded] = await Promise.all([
    smooth(true),
    smooth(false),
    expandMask(mask, w, h),
  ]);
  const filled =
    expanded.includes(0) && mask.includes(255)
      ? await repair(rgb, expanded, w, h, stage)
      : rgb;
  const packed = Buffer.alloc(6 * w * h);
  for (let i = 0; i < w * h; i++) {
    const j = 3 * (i + Math.floor(i / w) * w);
    packed[j] = fg[i]!;
    packed[j + 1] = bg[i]!;
    packed[j + 2] = a[i]!;
    for (let c = 0; c < 3; c++)
      packed[j + 3 * w + c] = mask[i] ? filled[3 * i + c]! : rgb[3 * i + c]!;
  }
  const png = await sharp(packed, {
    raw: { width: w * 2, height: h, channels: 3 },
  })
    .png()
    .toBuffer();
  await atomic(file, png);
  return png;
}
