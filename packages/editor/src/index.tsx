"use client";
import { useEffect, useRef, useState } from "react";
import {
  createShot,
  FPS,
  MAX_SHOTS,
  totalFrames,
  voices,
  type VideoProject,
  type Shot,
  type Track,
  type Profile,
  type Speech,
} from "@simple-post/video-core";

import { ShotInspector } from "./ShotInspector.js";
export type EditorAsset = { id: string; name: string; url: string };
export type VideoResult = { url: string; poster?: string; credits?: string[] };
export interface VideoHost {
  render(
    project: VideoProject,
    profile: Profile,
    signal: AbortSignal,
    onProgress: (message: string) => void,
  ): Promise<VideoResult>;
  upload?(file: File): Promise<EditorAsset>;
  narrate?(input: Speech): Promise<EditorAsset>;
}
export interface VideoEditorProps {
  musicLibrary?: readonly EditorAsset[];
  value: VideoProject;
  assets: Readonly<Record<string, EditorAsset>>;
  onChange: (project: VideoProject) => void;
  host: VideoHost;
  onExport?: (video: VideoResult, project: VideoProject) => void;
}
const clock = (seconds: number) =>
  new Date(Math.max(0, seconds) * 1000).toISOString().slice(14, 19);
export function VideoPlayer({
  video,
  poster,
  autoPlay = false,
  muted = false,
}: {
  video?: VideoResult;
  poster?: string;
  autoPlay?: boolean;
  muted?: boolean;
}) {
  return video ? (
    <video
      key={video.url}
      playsInline
      controls
      muted={muted}
      autoPlay={autoPlay}
      poster={video.poster ?? poster}
      src={video.url}
      aria-label="Video preview"
    />
  ) : poster ? (
    <img src={poster} alt="Selected photo" />
  ) : null;
}
export function VideoEditor({
  value,
  assets,
  onChange,
  host,
  onExport,
  musicLibrary = [],
}: VideoEditorProps) {
  const [selected, select] = useState<string>();
  const [mode, setMode] = useState<"photo" | "cut">("photo");
  const [take, setTake] = useState<{ key: string; video: VideoResult }>();
  const [finished, setFinished] = useState<{
    key: string;
    video: VideoResult;
  }>();
  const [activity, setActivity] = useState("");
  const [uploading, setUploading] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewAttempt, retryPreview] = useState(0);
  const [script, setScript] = useState("");
  const [voice, setVoice] = useState<Speech["voice"]>("marin");
  const [history, setHistory] = useState<VideoProject[]>([]);
  const latest = useRef(value);
  latest.current = value;
  const job = useRef<AbortController | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const drag = useRef<string | null>(null);
  const shot = value.shots.find((s) => s.id === selected) ?? value.shots[0];
  const index = value.shots.findIndex((s) => s.id === shot?.id);
  const length = totalFrames(value) / FPS;
  const key = JSON.stringify(value);
  const previewProject: VideoProject | undefined =
    mode === "cut"
      ? value
      : shot
        ? { schemaVersion: 1, name: "Shot preview", shots: [shot] }
        : undefined;
  const previewKey = JSON.stringify(previewProject);
  const currentTake = take?.key === previewKey ? take?.video : undefined;
  const exported = finished?.key === key ? finished.video : undefined;
  useEffect(() => {
    if (!previewKey || !shot) return;
    const controller = new AbortController();
    setPreviewError("");
    const timeout = setTimeout(() => {
      host
        .render(JSON.parse(previewKey), "preview", controller.signal, () => {})
        .then((video) => {
          if (!controller.signal.aborted) setTake({ key: previewKey, video });
        })
        .catch((e) => {
          if (!controller.signal.aborted) setPreviewError(e.message);
        });
    }, 400);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [host, previewKey, previewAttempt, Boolean(shot)]);
  useEffect(
    () => () => {
      job.current?.abort();
    },
    [],
  );
  const change = (next: VideoProject) => {
    const previous = latest.current;
    setHistory((h) => [...h.slice(-19), previous]);
    latest.current = next;
    onChange(next);
    setError("");
    setMode("photo");
  };
  function patch(changes: Partial<Shot>) {
    change({
      ...value,
      shots: value.shots.map((s) =>
        s.id === shot?.id ? { ...s, ...changes } : s,
      ),
    });
  }
  function move(id: string, dest: number) {
    const from = value.shots.findIndex((s) => s.id === id);
    if (from < 0 || dest < 0 || dest >= value.shots.length || from === dest)
      return;
    const shots = value.shots.slice();
    shots.splice(dest, 0, shots.splice(from, 1)[0]!);
    change({ ...value, shots });
    select(id);
  }
  async function addPhotos(files: FileList | File[]) {
    if (!host.upload || !files.length) return;
    if (files.length + latest.current.shots.length > MAX_SHOTS) {
      setError("A cut can contain up to 12 photos.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      const added: Shot[] = [];
      for (const file of Array.from(files)) {
        const a = await host.upload(file);
        added.push(createShot(crypto.randomUUID(), a.id));
      }
      const p = latest.current;
      if (p.shots.length + added.length > MAX_SHOTS)
        throw Error("A cut can contain up to 12 photos.");
      change({ ...p, shots: [...p.shots, ...added] });
      select(added[0]!.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  function addTrack(
    kind: "music" | "voiceover",
    asset: EditorAsset,
    credit?: string,
  ) {
    change({
      ...latest.current,
      [kind]: {
        assetId: asset.id,
        startSeconds: 0,
        gainDb: kind === "music" ? -10 : 0,
        credit,
      },
    });
  }
  async function audioFile(kind: "music" | "voiceover", file: File) {
    if (!host.upload) return;
    setUploading(true);
    try {
      addTrack(
        kind,
        await host.upload(file),
        kind === "music" ? file.name : undefined,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  async function speak() {
    if (!host.narrate) return;
    setUploading(true);
    setError("");
    try {
      addTrack(
        "voiceover",
        await host.narrate({ text: script, voice }),
        "AI-generated narration (OpenAI)",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }
  async function exportVideo() {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setRendering(true);
    setError("");
    setActivity("Preparing export");
    try {
      const video = await host.render(
        value,
        "export",
        controller.signal,
        setActivity,
      );
      if (!controller.signal.aborted) {
        setFinished({ key, video });
        if (JSON.stringify(latest.current) === key) onExport?.(video, value);
      }
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      job.current = null;
      setRendering(false);
      setActivity("");
    }
  }
  function trackControls(kind: "music" | "voiceover", title: string) {
    const track = value[kind];
    const update = (patch: Partial<Track>) =>
      track && change({ ...value, [kind]: { ...track, ...patch } });
    return (
      <section className="sv-inspect">
        <h3>{title}</h3>
        {kind === "music" && musicLibrary.length > 0 && (
          <label>
            Music library
            <select
              aria-label="Music library"
              value={
                musicLibrary.some((a) => a.id === track?.assetId)
                  ? track?.assetId
                  : ""
              }
              onChange={(e) => {
                const asset = musicLibrary.find((a) => a.id === e.target.value);
                if (asset) addTrack("music", asset, asset.name);
                else change({ ...value, music: undefined });
              }}
            >
              <option value="">
                {track && !musicLibrary.some((a) => a.id === track.assetId)
                  ? "Uploaded music"
                  : "No library track"}
              </option>
              {musicLibrary.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {track ? (
          <>
            <div className="sv-row">
              <strong>{assets[track.assetId]?.name ?? title}</strong>
              <button onClick={() => change({ ...value, [kind]: undefined })}>
                Remove
              </button>
            </div>
            <audio
              controls
              preload="metadata"
              src={assets[track.assetId]?.url}
              aria-label={title + " source"}
            />
            <label>
              Volume <span>{track.gainDb} dB</span>
              <input
                type="range"
                min="-60"
                max="0"
                value={track.gainDb}
                onChange={(e) => update({ gainDb: Number(e.target.value) })}
              />
            </label>
            <label>
              Start in source (s)
              <input
                type="number"
                step="0.1"
                min="0"
                max="86400"
                value={track.startSeconds}
                onChange={(e) =>
                  update({
                    startSeconds: Math.max(
                      0,
                      Math.min(86400, Number(e.target.value)),
                    ),
                  })
                }
              />
            </label>
            {kind === "music" && (
              <label>
                Music credit
                <input
                  value={track.credit ?? ""}
                  maxLength={300}
                  onChange={(e) => update({ credit: e.target.value })}
                />
              </label>
            )}
          </>
        ) : null}
        {host.upload && (
          <label className="sv-file">
            {track ? "Replace audio" : "Choose audio file"}
            <input
              aria-label={"Upload " + title.toLowerCase()}
              type="file"
              accept="audio/*"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void audioFile(kind, f);
              }}
            />
          </label>
        )}
      </section>
    );
  }
  return (
    <div className="sv-editor">
      <header className="sv-top">
        <div>
          <div className="sv-brand">Simple Video</div>
          <input
            className="sv-title"
            aria-label="Project name"
            maxLength={150}
            value={value.name}
            onChange={(e) => change({ ...value, name: e.target.value })}
            onBlur={() => {
              if (!value.name.trim())
                change({ ...value, name: "Untitled cut" });
            }}
          />
        </div>
        <div className="sv-actions">
          <button
            disabled={!history.length}
            onClick={() => {
              const p = history.at(-1)!;
              setHistory((h) => h.slice(0, -1));
              onChange(p);
            }}
          >
            Undo
          </button>
          <button
            className="sv-primary"
            disabled={!shot || rendering || uploading || !value.name.trim()}
            onClick={() => void exportVideo()}
          >
            {rendering ? activity : "Export MP4"}
          </button>
          {exported && (
            <a href={exported.url} download={(value.name || "video") + ".mp4"}>
              Download MP4
            </a>
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="sv-error">
          {error}
        </p>
      )}
      <main className="sv-layout">
        <section className="sv-workbench">
          <div className="sv-viewhead">
            <h2>Preview</h2>
            {shot && (
              <div className="sv-tabs">
                <button
                  aria-pressed={mode === "photo"}
                  onClick={() => setMode("photo")}
                >
                  Shot
                </button>
                <button
                  aria-pressed={mode === "cut"}
                  onClick={() => setMode("cut")}
                >
                  Full cut
                </button>
              </div>
            )}
          </div>
          <div
            className="sv-monitor"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!uploading) void addPhotos(e.dataTransfer.files);
            }}
          >
            {shot ? (
              <div className="sv-frame">
                <VideoPlayer
                  video={currentTake}
                  poster={assets[shot.assetId]?.url}
                />
              </div>
            ) : (
              <div className="sv-empty">
                <span className="sv-film" aria-hidden="true">
                  ▧
                </span>
                <h2>Start with your photos</h2>
                <p>Choose up to 12 images in playback order.</p>
                {host.upload && (
                  <button
                    className="sv-primary"
                    onClick={() => photoInput.current?.click()}
                    disabled={uploading}
                  >
                    {uploading ? "Importing…" : "Choose photos"}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="sv-status" aria-live="polite">
            <span>
              {shot
                ? currentTake
                  ? "Ready to play"
                  : previewError
                    ? "Preview unavailable"
                    : "Rendering preview…"
                : "No shots yet"}
            </span>
            <span>
              {clock(mode === "cut" ? length : (shot?.frames ?? 0) / FPS)} ·
              9∶16 · 30 fps
            </span>
          </div>
          {previewError && (
            <p className="sv-error" role="alert">
              {previewError}{" "}
              <button onClick={() => retryPreview((n) => n + 1)}>
                Retry preview
              </button>
            </p>
          )}
          <div className="sv-viewhead">
            <h2>
              Storyboard{" "}
              <small>
                {value.shots.length} / {MAX_SHOTS}
              </small>
            </h2>
            {host.upload && (
              <button
                disabled={uploading || value.shots.length >= MAX_SHOTS}
                onClick={() => photoInput.current?.click()}
              >
                + Add photos
              </button>
            )}
          </div>
          <input
            hidden
            ref={photoInput}
            aria-label="Upload photos"
            type="file"
            multiple
            accept="image/*"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void addPhotos(files);
            }}
          />
          <div className="sv-timeline">
            {value.shots.map((s, i) => (
              <button
                key={s.id}
                aria-label={"Select shot " + (i + 1)}
                aria-pressed={s.id === shot?.id}
                draggable
                onDragStart={() => {
                  drag.current = s.id;
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag.current) move(drag.current, i);
                  drag.current = null;
                }}
                onClick={() => {
                  select(s.id);
                  setMode("photo");
                }}
              >
                <img src={assets[s.assetId]?.url} alt="" />
                <span>
                  {String(i + 1).padStart(2, "0")}{" "}
                  <b>{Number((s.frames / FPS).toFixed(2))}s</b>
                </span>
              </button>
            ))}
          </div>
        </section>
        <aside>
          <div className="sv-viewhead">
            <h2>Shot settings</h2>
            {shot && (
              <small>
                {index + 1} of {value.shots.length}
              </small>
            )}
          </div>
          {shot ? (
            <ShotInspector
              shot={shot}
              index={index}
              count={value.shots.length}
              move={(to) => move(shot.id, to)}
              patch={patch}
              remove={() =>
                change({
                  ...value,
                  shots: value.shots.filter((s) => s.id !== shot.id),
                })
              }
              applyToAll={() =>
                change({
                  ...value,
                  shots: value.shots.map((s) => ({
                    ...s,
                    frames: shot.frames,
                    direction: shot.direction,
                    intensity: shot.intensity,
                    fit: shot.fit,
                  })),
                })
              }
            />
          ) : (
            <p className="sv-hint">
              Add a photo to edit its timing and motion.
            </p>
          )}
          {trackControls("music", "Music")}
          {trackControls("voiceover", "Voiceover")}
          {host.narrate && (
            <details className="sv-inspect">
              <summary>Generate AI voiceover</summary>
              <label>
                Script
                <textarea
                  value={script}
                  maxLength={2000}
                  onChange={(e) => setScript(e.target.value)}
                />
              </label>
              <label>
                Voice
                <select
                  value={voice}
                  onChange={(e) => setVoice(e.target.value as Speech["voice"])}
                >
                  {voices.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <p>Uses your OpenAI API key. The voice is AI-generated.</p>
              <button
                disabled={uploading || !script.trim()}
                onClick={() => void speak()}
              >
                {uploading ? "Working…" : "Generate voiceover"}
              </button>
            </details>
          )}
        </aside>
      </main>
    </div>
  );
}
