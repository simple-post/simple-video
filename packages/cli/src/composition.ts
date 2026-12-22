import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import {
  cameraMove,
  FPS,
  totalFrames,
  videoDimensions,
  videoProjectSchema,
  type VideoProject,
  type Profile,
} from "@simple-post/video-core";
import { template, type Scene } from "./spec.js";
import {
  assemble,
  renderScene,
  validateMedia,
  RENDER_VERSION,
} from "./render.js";
import { exists } from "./runtime.js";
import { atomic, command, fileHash, withLock } from "./io.js";
import { depthMap } from "./depth.js";
import { layerAtlas } from "./lama.js";
export { installLama, LAMA_VERSION } from "./lama.js";
import { thickenDepth } from "./depthflow.js";
import { mixTracks } from "./tracks.js";

export { DEPTH_VERSION } from "./depth.js";
export { RENDER_VERSION } from "./render.js";
export { musicPresets, presetWav, scoreWav } from "./soundtrack.js";
export type RenderOptions = {
  files: Readonly<Record<string, string>>;
  root: string;
  profile: Profile;
  parallaxEngine?: "cpu" | "depthflow";
  progress?: (shot: number, total: number) => void;
  onStage?: (message: string) => void;
};

async function normalizePhoto(path: string, root: string) {
  const output = resolve(root, "normalized", (await fileHash(path)) + ".png");
  if (!(await exists(output))) {
    const image = await sharp(path, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize({
        width: 2560,
        height: 2560,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toColourspace("srgb")
      .png()
      .toBuffer();
    await atomic(output, image);
  }
  return output;
}

/** Return the standard depth PNG or a LaMa layer atlas for an opt-in shot. */
export async function preparePhotoDepth(
  path: string,
  root: string,
  onStage?: (message: string) => void,
  lama = false,
) {
  onStage?.("Preparing photo");
  const photo = await readFile(await normalizePhoto(path, root));
  const map = await depthMap(
    photo,
    resolve(root, "renders", RENDER_VERSION, "depth"),
    undefined,
    onStage,
  );
  onStage?.("Preparing depth edges");
  return lama
    ? layerAtlas(photo, map, resolve(root, "renders", RENDER_VERSION), onStage)
    : thickenDepth(map);
}

/** Trusted host boundary. Only the host resolves asset IDs to local files. */
export async function renderProject(
  input: VideoProject,
  options: RenderOptions,
) {
  const project = videoProjectSchema.parse(input);
  const root = resolve(options.root);
  const source = (id: string) => {
    const file = Object.hasOwn(options.files, id) && options.files[id];
    if (!file) throw new Error("Missing file for asset " + id);
    return resolve(file);
  };
  const tracks = [project.music, project.voiceover].flatMap((track) =>
    track
      ? [
          {
            ...track,
            file: source(track.assetId),
            voice: track === project.voiceover,
          },
        ]
      : [],
  );
  return withLock(root, async () => {
    const work = await mkdtemp(resolve(root, "cut-"));
    try {
      const cache = resolve(root, "renders", RENDER_VERSION);
      const spec = template("story");
      const { width, height } = videoDimensions(
        project.aspectRatio,
        options.profile,
      );
      Object.assign(spec.video, { width, height });
      spec.video.fps = FPS;
      spec.video.audio = "silent";
      const assets: Record<string, string> = Object.create(null);
      options.onStage?.("Preparing photos");
      for (const id of new Set(project.shots.map((s) => s.assetId))) {
        assets[id] = await normalizePhoto(source(id), root);
      }
      const clips: string[] = [];
      for (const [index, shot] of project.shots.entries()) {
        options.progress?.(index + 1, project.shots.length);
        const stage = (message: string) =>
          options.onStage?.(
            project.shots.length > 1
              ? `Shot ${index + 1} of ${project.shots.length} · ${message}`
              : message,
          );
        stage("Checking saved shot");
        const camera = cameraMove(shot);
        const scene: Scene = {
          ...(camera && { camera }),
          id: shot.id,
          assets: [shot.assetId],
          layout: "full",
          duration: shot.frames / FPS,
          caption: shot.caption,
          captionPosition: shot.captionPosition,
          ...(shot.captionStyle && { captionStyle: shot.captionStyle }),
          ...(shot.fit === "cover" && shot.cropPosition
            ? { cropPosition: shot.cropPosition }
            : {}),
          panDirection:
            shot.direction === "left" || shot.direction === "diagonal-back"
              ? -1
              : 1,
        };
        const video = {
          ...spec.video,
          motion:
            shot.direction === "still"
              ? ("static" as const)
              : ("parallax" as const),
          parallaxPath: shot.direction.startsWith("diagonal")
            ? ("diagonal" as const)
            : ("pan" as const),
          parallaxFit: shot.fit,
          parallaxIntensity: shot.intensity,
          parallaxEngine: shot.lama
            ? ("lama" as const)
            : (options.parallaxEngine ?? spec.video.parallaxEngine),
          parallaxStrength: shot.intensity / 2,
        };
        clips.push(
          await renderScene(
            scene,
            assets,
            { ...spec, video },
            cache,
            undefined,
            stage,
          ),
        );
      }
      const duration = totalFrames(project) / FPS;
      options.onStage?.("Assembling video");
      const output = await assemble(clips, duration, spec, work);
      if (tracks.length) options.onStage?.("Mixing audio");
      await mixTracks(output, duration, tracks);
      options.onStage?.("Checking the finished video");
      const report = await validateMedia(output, spec, duration);
      const poster = resolve(work, "poster.jpg");
      const posterSize = videoDimensions(project.aspectRatio, "preview");
      await command("ffmpeg", [
        "-loglevel",
        "error",
        "-i",
        output,
        "-frames:v",
        "1",
        "-vf",
        `scale=${posterSize.width}:${posterSize.height}`,
        poster,
      ]);
      return {
        output,
        poster,
        dispose: () => rm(work, { recursive: true, force: true }),
        report,
        credits: tracks.flatMap((track) =>
          track.credit ? [track.credit] : [],
        ),
      };
    } catch (error) {
      await rm(work, { recursive: true, force: true });
      throw error;
    }
  });
}
