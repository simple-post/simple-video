import sharp from "sharp";
import { coverImage, type DepthPanel } from "./parallax.js";
import type { CropPosition } from "@simple-post/video-core";

export type Layers = {
  control: Buffer;
  background: Buffer;
  travelHeight: number;
  inset?: { x: number; y: number; width: number; height: number };
};
export async function decodeLayers(
  atlas: Buffer,
  width: number,
  height: number,
  fit: string,
  position?: CropPosition,
): Promise<Layers> {
  const meta = await sharp(atlas).metadata();
  const w = meta.width / 2,
    h = meta.height;
  const contain = fit === "contain";
  const scale = contain
    ? 0.72 * Math.min(width / w, height / h)
    : Math.max(width / w, height / h);
  const rw = Math.max(1, Math.round(w * scale)),
    rh = Math.max(1, Math.round(h * scale));
  async function plane(left: number) {
    const image = sharp(atlas).extract({ left, top: 0, width: w, height: h });
    if (!contain)
      return (
        await coverImage(await image.png().toBuffer(), width, height, position)
      )
        .raw()
        .toBuffer();
    const x = Math.floor((width - rw) / 2),
      y = Math.floor((height - rh) / 2);
    return image
      .resize(rw, rh, { fit: "fill" })
      .extend({
        left: x,
        right: width - rw - x,
        top: y,
        bottom: height - rh - y,
        background: "black",
      })
      .raw()
      .toBuffer();
  }
  return {
    control: await plane(0),
    background: await plane(w),
    travelHeight: contain ? height : rh,
    inset: contain
      ? {
          x: Math.floor((width - rw) / 2),
          y: Math.floor((height - rh) / 2),
          width: rw,
          height: rh,
        }
      : undefined,
  };
}

// Trace independent, smoothed near and far depth fields. Keep source detail
// outside the repaired region, including the original full-resolution subject.
export function layeredFrame(
  panel: DepthPanel,
  layers: Layers,
  progress: number,
  intensity: number,
  direction: number,
  path: string,
  intro: number,
) {
  const { width: w, height: h, rgb } = panel,
    { control, background, travelHeight } = layers;
  const frame = Buffer.allocUnsafe(w * h * 3);
  const {
    x: left,
    y: top,
    width: innerW,
    height: innerH,
  } = layers.inset ?? { x: 0, y: 0, width: w, height: h };
  const phase = progress === 1 ? 0 : progress,
    amount = direction * intensity * travelHeight * 0.1;
  const dx =
    amount *
    (path === "orbit" ? Math.sin(2 * Math.PI * phase) : 2 * progress - 1);
  const dy =
    path === "diagonal"
      ? -dx
      : path === "orbit"
        ? amount * Math.cos(2 * Math.PI * phase)
        : 0;
  const mirror = (v: number, n: number) => {
    const a = Math.abs((v + 0.5) % (2 * n));
    return Math.min(n - 1, Math.max(0, Math.min(a, 2 * n - a) - 0.5));
  };
  function sample(data: Buffer, x: number, y: number, c: number) {
    const ix = Math.floor(x),
      iy = Math.floor(y),
      fx = x - ix,
      fy = y - iy;
    const a = (iy * w + ix) * 3 + c,
      b = ix === w - 1 ? a : a + 3,
      k = iy === h - 1 ? 0 : w * 3;
    return (
      (data[a]! * (1 - fx) + data[b]! * fx) * (1 - fy) +
      (data[a + k]! * (1 - fx) + data[b + k]! * fx) * fy
    );
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const px = (x + 0.5 - w / 2) / intro + w / 2 - 0.5,
        py = (y + 0.5 - h / 2) / intro + h / 2 - 0.5;
      if (
        layers.inset &&
        (px < left || py < top || px >= left + innerW || py >= top + innerH)
      ) {
        for (let c = 0; c < 3; c++)
          frame[(y * w + x) * 3 + c] = sample(rgb, px, py, c);
        continue;
      }
      let nx = px,
        ny = py,
        bx = px,
        by = py;
      for (let pass = 0; pass < 2; pass++) {
        const near = sample(control, nx, ny, 0) / 255 - 0.3,
          far = sample(control, bx, by, 1) / 255 - 0.3;
        nx = left + mirror(px - left + dx * near, innerW);
        ny = top + mirror(py - top + dy * near, innerH);
        bx = left + mirror(px - left + dx * far, innerW);
        by = top + mirror(py - top + dy * far, innerH);
      }
      const alpha = sample(control, nx, ny, 2) / 255;
      const back = sample(control, bx, by, 2) > 0 ? background : rgb;
      for (let c = 0; c < 3; c++)
        frame[(y * w + x) * 3 + c] = Math.round(
          alpha * sample(rgb, nx, ny, c) +
            (1 - alpha) * sample(back, bx, by, c),
        );
    }
  return frame;
}
