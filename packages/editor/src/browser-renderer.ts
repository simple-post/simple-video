import {
  captionAppearance,
  FPS,
  totalFrames,
  videoDimensions,
  videoProjectSchema,
  type Shot,
  type VideoProject,
} from "@simple-post/video-core";
import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeAudio,
  canEncodeVideo,
  type VideoEncodingConfig,
} from "mediabunny";
import type { EditorAsset, RenderVideo, VideoHost } from "./index.js";
import { liveCamera, loadTexture } from "./live-camera.js";

function captionCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw Error("Could not create the caption surface.");
  return {
    canvas,
    draw(shot: Shot) {
      context.clearRect(0, 0, width, height);
      const preset = captionAppearance[shot.captionStyle ?? "band"];
      let fontSize = Math.round(Math.min(width, height) * preset.scale);
      const side = width * (preset.inset ? 0.1 : 0.06);
      const padding = width * 0.025;
      const words = shot.caption.trim().split(/\s+/);
      let lines: string[], lineHeight: number, band: number;
      do {
        context.font = `bold ${fontSize}px ${preset.serif ? "Georgia, serif" : "Arial, sans-serif"}`;
        lineHeight = fontSize * 1.16;
        lines = [];
        let line = "";
        for (const word of words) {
          const next = line ? line + " " + word : word;
          if (context.measureText(next).width <= width - 2 * side) {
            line = next;
            continue;
          }
          if (line) lines.push(line);
          line = "";
          for (const character of Array.from(word)) {
            if (
              context.measureText(line + character).width >
              width - 2 * side
            ) {
              lines.push(line);
              line = "";
            }
            line += character;
          }
        }
        if (line) lines.push(line);
        band = lines.length * lineHeight + 2 * padding;
        if (band <= height * 0.76) break;
        fontSize -= Math.max(1, Math.floor(fontSize * 0.08));
      } while (fontSize > 1);
      const top =
        shot.captionPosition === "top" ? height * 0.12 : height * 0.88 - band;
      if (preset.background) {
        context.fillStyle = preset.background;
        if (preset.inset) {
          context.beginPath();
          context.roundRect(
            width * 0.06,
            top,
            width * 0.88,
            band,
            width * 0.02,
          );
          context.fill();
        } else {
          context.fillRect(0, top, width, band);
        }
      }
      context.fillStyle = preset.color;
      context.strokeStyle = preset.stroke ?? "transparent";
      context.lineWidth = Math.max(1, fontSize * 0.09);
      context.lineJoin = "round";
      context.textAlign = "center";
      context.textBaseline = "middle";
      for (const [index, line] of lines.entries()) {
        const y = top + padding + (index + 0.5) * lineHeight;
        if (preset.stroke) context.strokeText(line, width / 2, y);
        context.fillText(line, width / 2, y);
      }
    },
  };
}

function assetUrl(assets: Readonly<Record<string, EditorAsset>>, id: string) {
  const url = Object.hasOwn(assets, id) && assets[id].url;
  if (!url) throw Error("A photo or audio file is missing from this project.");
  return url;
}

const sampleRate = 48000;
const audioConfig = {
  codec: "aac",
  quality: new Quality({ bitrate: 192000 }),
} as const;

async function mixAudio(
  project: VideoProject,
  assets: Readonly<Record<string, EditorAsset>>,
  signal: AbortSignal,
) {
  const duration = totalFrames(project) / FPS;
  const audio = new OfflineAudioContext(
    2,
    Math.round(duration * sampleRate),
    sampleRate,
  );
  for (const track of [project.music, project.voiceover]) {
    if (!track) continue;
    const file = Object.hasOwn(assets, track.assetId)
      ? assets[track.assetId]?.file
      : undefined;
    let bytes: ArrayBuffer;
    if (file) {
      bytes = await file.arrayBuffer();
    } else {
      const response = await fetch(assetUrl(assets, track.assetId), { signal });
      if (!response.ok)
        throw Error("Could not load the audio file for browser export.");
      bytes = await response.arrayBuffer();
    }
    const buffer = await audio.decodeAudioData(bytes).catch(() => {
      throw Error(
        "This browser could not decode the audio file. Try a WAV or MP3.",
      );
    });
    signal.throwIfAborted();
    if (track.startSeconds >= buffer.duration)
      throw Error("Choose an audio file with an excerpt inside its duration.");
    if (
      track === project.voiceover &&
      buffer.duration - track.startSeconds > duration + 0.05
    )
      throw Error(
        "Voiceover exceeds the cut. Extend the shots or shorten the narration.",
      );
    const source = audio.createBufferSource();
    source.buffer = buffer;
    const gain = audio.createGain();
    gain.gain.value = Math.pow(10, track.gainDb / 20);
    source.connect(gain).connect(audio.destination);
    source.start(0, track.startSeconds, duration);
  }
  const mixed = await audio.startRendering();
  signal.throwIfAborted();
  for (let channel = 0; channel < mixed.numberOfChannels; channel++) {
    const samples = mixed.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.max(-0.94, Math.min(0.94, samples[i]));
    }
  }
  return mixed;
}

let aacFallback: Promise<void> | undefined;
async function ensureAac() {
  const config = {
    numberOfChannels: 2,
    sampleRate,
    quality: audioConfig.quality,
  };
  if (await canEncodeAudio("aac", config)) return;
  aacFallback ??= import("@mediabunny/aac-encoder")
    .then(({ registerAacEncoder }) => registerAacEncoder())
    .catch((error: unknown) => {
      aacFallback = undefined;
      throw error;
    });
  await aacFallback;
  if (!(await canEncodeAudio("aac", config)))
    throw Error("AAC encoding is unavailable in this browser.");
}

export async function renderInBrowser(
  input: VideoProject,
  profile: Parameters<RenderVideo>[1],
  signal: AbortSignal,
  onProgress: (message: string) => void,
  assets: Readonly<Record<string, EditorAsset>>,
  prepareDepth: VideoHost["prepareDepth"],
) {
  signal.throwIfAborted();
  const project = videoProjectSchema.parse(input);
  const frames = totalFrames(project);
  let size = videoDimensions(project.aspectRatio, profile);
  if (profile === "preview")
    size = { width: size.width * 2, height: size.height * 2 };
  const encoding: VideoEncodingConfig = {
    codec: "avc",
    quality: new Quality({
      bitrate: profile === "preview" ? 4_000_000 : 8_000_000,
    }),
    latencyMode: "quality",
  };
  const canEncode = (dimensions: typeof size) =>
    canEncodeVideo("avc", {
      ...dimensions,
      frameRate: FPS,
      quality: encoding.quality,
    });
  if (!(await canEncode(size))) {
    if (profile === "preview") {
      size = videoDimensions(project.aspectRatio, profile);
      encoding.quality = new Quality({ bitrate: 1_500_000 });
    }
    if (profile !== "preview" || !(await canEncode(size)))
      throw Error(
        "H.264 encoding is unavailable in this browser at the selected resolution.",
      );
  }
  signal.throwIfAborted();
  if (!prepareDepth && project.shots.some((shot) => shot.direction !== "still"))
    throw Error(
      "Parallax needs a depth map service. Choose Off in Parallax direction to export without depth.",
    );

  const canvas = document.createElement("canvas");
  const camera = liveCamera(canvas);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat(), target });
  const video = new CanvasSource(canvas, encoding);
  const audio =
    project.music || project.voiceover
      ? new AudioBufferSource(audioConfig)
      : undefined;
  try {
    camera.setSize(size.width, size.height);
    output.addVideoTrack(video, { frameRate: FPS });
    if (audio) output.addAudioTrack(audio);
    let mix: AudioBuffer | undefined;
    if (audio) {
      onProgress("Preparing audio in this browser");
      await ensureAac();
      signal.throwIfAborted();
      mix = await mixAudio(project, assets, signal);
    }
    await output.start();
    if (audio && mix) {
      await audio.add(mix);
      audio.close();
    }

    const captions = project.shots.some((shot) => shot.caption.trim())
      ? captionCanvas(size.width, size.height)
      : undefined;
    const depthUrls = new Map<string, string>();
    let frame = 0;
    let lastYield = performance.now();
    for (const [index, shot] of project.shots.entries()) {
      signal.throwIfAborted();
      const label = `Shot ${index + 1} of ${project.shots.length}`;
      onProgress(label + " · Loading photo");
      camera.upload(
        await loadTexture(assetUrl(assets, shot.assetId), signal),
        0,
      );
      const hasDepth = shot.direction !== "still";
      if (hasDepth) {
        const key = JSON.stringify([shot.assetId, !!shot.lama]);
        let url = depthUrls.get(key);
        if (!url) {
          url = await prepareDepth!(
            shot.assetId,
            signal,
            (message) => onProgress(label + " · " + message),
            shot.lama,
          );
          depthUrls.set(key, url);
        }
        camera.upload(await loadTexture(url, signal), 1);
      }
      const captioned = !!shot.caption.trim();
      if (captioned && captions) {
        captions.draw(shot);
        camera.upload(captions.canvas, 2);
      }
      for (let local = 0; local < shot.frames; local++, frame++) {
        signal.throwIfAborted();
        if (local === 0 || frame % FPS === 0)
          onProgress(
            label +
              ` · Encoding in browser (${Math.floor((100 * frame) / frames)}%)`,
          );
        if (!camera.draw(shot, local, hasDepth, captioned))
          throw Error("The browser lost its graphics context during export.");
        await video.add(frame / FPS, 1 / FPS, { keyFrame: local === 0 });
        if (performance.now() - lastYield > 16) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      }
    }
    onProgress("Finishing MP4 in this browser");
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer) throw Error("The browser did not produce an MP4.");
    const file = new Blob([target.buffer], { type: "video/mp4" });
    const url = URL.createObjectURL(file);
    return {
      url,
      file,
      credits: [project.music, project.voiceover].flatMap((track) =>
        track?.credit ? [track.credit] : [],
      ),
      dispose: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    camera.release();
  }
}
