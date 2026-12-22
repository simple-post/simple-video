import { z } from "zod";

export const FPS = 30;
export const MAX_SHOTS = 12;
export const aspectRatios = [
  "9:16",
  "3:4",
  "4:5",
  "1:1",
  "4:3",
  "16:9",
] as const;
export type AspectRatio = (typeof aspectRatios)[number];
export const defaultAspectRatio: AspectRatio = "9:16";

export function videoDimensions(
  aspectRatio: AspectRatio = defaultAspectRatio,
  profile: Profile = "export",
) {
  const [w, h] = aspectRatio.split(":").map(Number);
  const unit = (profile === "preview" ? 360 : 1080) / Math.min(w, h);
  return { width: Math.round(w * unit), height: Math.round(h * unit) };
}

const coordinate = z.number().min(0).max(1);
const cropPositionSchema = z.strictObject({ x: coordinate, y: coordinate });
export type CropPosition = z.infer<typeof cropPositionSchema>;
export const centerCrop: Readonly<CropPosition> = { x: 0.5, y: 0.5 };
const assetId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
export const directions = [
  "right",
  "left",
  "diagonal-forward",
  "diagonal-back",
  "still",
] as const;
export const voices = ["marin", "cedar", "coral", "sage"] as const;
export const speechSchema = z.strictObject({
  text: z.string().trim().min(1).max(2000),
  voice: z.enum(voices),
});
export type Speech = z.infer<typeof speechSchema>;
export const captionStyles = ["band", "outline", "card", "title"] as const;
export type CaptionStyle = (typeof captionStyles)[number];
export type CaptionAppearance = {
  color: string;
  background?: string;
  inset?: boolean;
  stroke?: string;
  serif?: boolean;
  scale: number;
};
export const captionAppearance: Readonly<
  Record<CaptionStyle, CaptionAppearance>
> = {
  band: { color: "#ffffff", background: "#00000099", scale: 0.0602 },
  outline: { color: "#ffffff", stroke: "#111111", scale: 0.0602 },
  card: { color: "#1d170f", background: "#fff1d8", inset: true, scale: 0.055 },
  title: { color: "#fff4df", stroke: "#251911", serif: true, scale: 0.076 },
};
const motionAmount = z.number().min(0.01).max(0.5);
export const shotSchema = z.strictObject({
  id: assetId,
  assetId,
  frames: z.number().int().min(15).max(450),
  direction: z.enum(directions),
  lama: z.boolean().optional(),
  intensity: z.number().min(0.01).max(0.5),
  zoom: z
    .strictObject({
      direction: z.enum(["off", "in", "out"]),
      amount: motionAmount,
    })
    .optional(),
  pan: z
    .strictObject({
      direction: z.enum(["off", "left", "right", "up", "down"]),
      amount: motionAmount,
    })
    .optional(),
  fit: z.enum(["cover", "contain"]),
  cropPosition: cropPositionSchema.optional(),
  caption: z.string().max(300),
  captionStyle: z.enum(captionStyles).optional(),
  captionPosition: z.enum(["top", "bottom"]),
});
export type Shot = z.infer<typeof shotSchema>;
export function createShot(id: string, assetId: string): Shot {
  return {
    id,
    assetId,
    frames: 60,
    direction: "right",
    intensity: 0.105,
    fit: "cover",
    caption: "",
    captionPosition: "bottom",
  };
}
const audioTrack = z.strictObject({
  assetId,
  startSeconds: z.number().min(0).max(86400),
  gainDb: z.number().min(-60).max(0),
  credit: z.string().max(300).optional(),
});
export const videoProjectSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    aspectRatio: z.enum(aspectRatios).optional(),
    name: z.string().trim().min(1).max(150),
    shots: z.array(shotSchema).min(1).max(MAX_SHOTS),
    music: audioTrack.optional(),
    voiceover: audioTrack.optional(),
  })
  .refine(
    (p) => new Set(p.shots.map((s) => s.id)).size === p.shots.length,
    "Shot IDs must be unique",
  );
export type VideoProject = z.infer<typeof videoProjectSchema>;
export function createEmptyProject(): VideoProject {
  return { schemaVersion: 1, name: "Untitled cut", shots: [] };
}
export type Track = z.infer<typeof audioTrack>;
export type Profile = "preview" | "export";
export function totalFrames(project: VideoProject) {
  return project.shots.reduce((sum, shot) => sum + shot.frames, 0);
}
export function shotAtFrame(project: VideoProject, frame: number) {
  let start = 0;
  for (const [index, shot] of project.shots.entries()) {
    if (frame < start + shot.frames || index === project.shots.length - 1)
      return {
        index,
        shot,
        start,
        localFrame: Math.max(0, Math.min(shot.frames - 1, frame - start)),
      };
    start += shot.frames;
  }
  throw new Error("Add a photo to the project first.");
}
export const projectFileSchema = z.strictObject({
  project: videoProjectSchema,
  files: z.record(assetId, z.string().min(1)),
});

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
