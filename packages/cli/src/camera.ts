import type { Shot } from "@simple-post/video-core";

export type CameraMove = { zoom: number; panX: number; panY: number };

export function cameraMove({ zoom, pan }: Shot): CameraMove | undefined {
  const scale =
    zoom?.direction === "in"
      ? zoom.amount
      : zoom?.direction === "out"
        ? -zoom.amount
        : 0;
  const panX =
    pan?.direction === "right"
      ? pan.amount
      : pan?.direction === "left"
        ? -pan.amount
        : 0;
  const panY =
    pan?.direction === "down"
      ? pan.amount
      : pan?.direction === "up"
        ? -pan.amount
        : 0;
  if (scale || panX || panY) return { zoom: scale, panX, panY };
}

// Pan distance is measured in output-frame widths/heights. Reserve enough margin
// at the widest point to pan without uncovering a frame edge.
export function cameraFilter(
  move: CameraMove,
  width: number,
  height: number,
  fps: number,
  frames: number,
  framesPerInput: number,
) {
  const time = `(on/${Math.max(1, frames - 1)})`;
  const margin = Math.max(Math.abs(move.panX), Math.abs(move.panY));
  const zoomTime = move.zoom < 0 ? `(1-${time})` : time;
  const scale = `${1 + margin}*(1+${Math.abs(move.zoom)}*${zoomTime})`;
  const offset = (axis: string, delta: number) =>
    `(${axis}-${axis}/zoom)/2+(${time}-0.5)*(${delta})*${axis}/zoom`;
  return `scale=${width * 2}:${height * 2},format=yuv444p,zoompan=z='${scale}':x='${offset("iw", move.panX)}':y='${offset("ih", move.panY)}':d=${framesPerInput}:s=${width}x${height}:fps=${fps},setsar=1`;
}

export function cameraStage(move: CameraMove) {
  if (!move.zoom) return "Rendering pan";
  return move.panX || move.panY ? "Rendering zoom and pan" : "Rendering zoom";
}
