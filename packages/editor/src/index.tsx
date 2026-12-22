"use client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Clapperboard,
  Download,
  FileVideo,
  ImagePlus,
  LoaderCircle,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  createEmptyProject,
  createShot,
  aspectRatios,
  defaultAspectRatio,
  type AspectRatio,
  FPS,
  MAX_SHOTS,
  voices,
  type VideoProject,
  type Shot,
  type Track,
  type Profile,
  type Speech,
} from "@simple-post/video-core";

import { EditorPreview } from "./EditorPreview.js";
import { ShotFraming, ShotMotion, ShotText } from "./ShotInspector.js";
export type EditorAsset = {
  id: string;
  name: string;
  url: string;
  thumbnailUrl?: string;
  /** Optional bytes for local audio editing when the browser cannot fetch its URL. */
  file?: Blob;
};
export type VideoResult = {
  url: string;
  poster?: string;
  credits?: string[];
  /** Browser exports also provide the MP4 bytes for a host to save or upload. */
  file?: Blob;
  dispose?: () => void;
};
export type RenderVideo = (
  project: VideoProject,
  profile: Profile,
  signal: AbortSignal,
  onProgress: (message: string) => void,
) => Promise<VideoResult>;
export type RenderEngine = "browser" | "backend";
export type RenderMode = RenderEngine | "both";

type BrowserRenderer = typeof import("./browser-renderer.js").renderInBrowser;

export async function renderInBrowser(...args: Parameters<BrowserRenderer>) {
  const renderer = await import("./browser-renderer.js");
  return renderer.renderInBrowser(...args);
}

export interface VideoHost {
  render?: RenderVideo;
  /** Return a grayscale depth URL, or the layer atlas URL when lama is true. */
  supportsLama?: boolean;
  prepareDepth?(
    assetId: string,
    signal: AbortSignal,
    onProgress: (message: string) => void,
    lama?: boolean,
  ): Promise<string>;
  upload?(file: File): Promise<EditorAsset>;
  /**
   * Import an ordered selection together when the host creates a whole project at once.
   * The editor calls this only while the project has no shots, because the returned
   * project replaces the current one. Later additions use `upload`.
   */
  importPhotos?(files: File[]): Promise<VideoProject>;
  uploadAudio?(file: File): Promise<EditorAsset>;
  narrate?(input: Speech): Promise<EditorAsset>;
}
const defaultProjectName = createEmptyProject().name;
type DraftHistoryEntry = {
  project: VideoProject;
  selected?: string;
  narration?: { script: string; voice: Speech["voice"] };
};
export type EditorTheme = "simple-post" | "simple-photo";
export interface VideoEditorProps {
  theme?: EditorTheme;
  renderMode?: RenderMode;
  defaultRenderEngine?: RenderEngine;
  musicLibrary?: readonly EditorAsset[];
  /** A host can show import progress or a retry in the empty preview. */
  emptyPhotoState?: ReactNode;
  /** Optional monthly AI voiceover allowance in minutes shown in the voiceover panel. */
  narrationLimit?: number;
  value: VideoProject;
  assets: Readonly<Record<string, EditorAsset>>;
  onChange: (project: VideoProject) => void;
  host: VideoHost;
  /** Hide standalone MP4 actions when a host saves the cut for later rendering. */
  showExport?: boolean;
  onExport?: (video: VideoResult, project: VideoProject) => void;
}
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
type SettingsPanel = "framing" | "motion" | "text" | "music" | "voiceover";

function SettingsSection({
  id,
  title,
  expanded,
  toggle,
  children,
}: {
  id: string;
  title: string;
  expanded: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="sv-settings-section">
      <h3>
        <button
          type="button"
          id={id + "-toggle"}
          aria-controls={id}
          aria-expanded={expanded}
          onClick={toggle}
        >
          {title}
          <ChevronDown aria-hidden="true" />
        </button>
      </h3>
      <section
        id={id}
        aria-labelledby={id + "-toggle"}
        className="sv-inspect sv-settings-body"
        hidden={!expanded}
      >
        {children}
      </section>
    </div>
  );
}

export function VideoEditor({
  value,
  assets,
  onChange,
  host,
  onExport,
  showExport = true,
  musicLibrary = [],
  emptyPhotoState,
  narrationLimit,
  theme = "simple-post",
  renderMode = "backend",
  defaultRenderEngine = "backend",
}: VideoEditorProps) {
  const canImportPhotos = Boolean(host.importPhotos || host.upload);
  const supportsAudioUpload = Boolean(host.uploadAudio || host.upload);
  const nameId = useId();
  const panelId = useId();
  const [mobilePanel, setMobilePanel] = useState<"storyboard" | "settings">(
    "storyboard",
  );
  const [openSettings, setOpenSettings] = useState<SettingsPanel | null>(
    "framing",
  );
  const layout = useRef<HTMLElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const [importStatus, setImportStatus] = useState("");
  const [selected, select] = useState<string>();
  const [mode, setMode] = useState<"photo" | "cut" | "crop">("photo");
  const [finished, setFinished] = useState<{
    key: string;
    engine: RenderEngine;
    video: VideoResult;
  }>();
  const [selectedEngine, selectEngine] = useState(defaultRenderEngine);
  const engine =
    renderMode === "both"
      ? host.render
        ? selectedEngine
        : "browser"
      : renderMode;
  const currentEngine = useRef(engine);
  currentEngine.current = engine;
  const browserAssets = engine === "browser" ? assets : undefined;
  const render = useMemo<RenderVideo>(() => {
    if (browserAssets)
      return async (project, profile, signal, progress) =>
        (await import("./browser-renderer.js")).renderInBrowser(
          project,
          profile,
          signal,
          progress,
          browserAssets,
          host.prepareDepth,
        );
    return (project, profile, signal, progress) => {
      if (!host.render)
        return Promise.reject(Error("Backend rendering is unavailable."));
      return host.render(project, profile, signal, progress);
    };
  }, [browserAssets, host]);
  const [activity, setActivity] = useState("");
  const [uploading, setUploading] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const [script, setScript] = useState("");
  const [voice, setVoice] = useState<Speech["voice"]>("marin");
  const [history, setHistory] = useState<DraftHistoryEntry[]>([]);
  const latest = useRef(value);
  latest.current = value;
  const job = useRef<AbortController | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const drag = useRef<string | null>(null);
  const shot = value.shots.find((s) => s.id === selected) ?? value.shots[0];
  const index = value.shots.findIndex((s) => s.id === shot?.id);
  const panel = mobilePanel;
  const waitingForPhotos = !shot && emptyPhotoState != null;
  const settings =
    !shot && (openSettings === "motion" || openSettings === "text")
      ? "framing"
      : openSettings;
  const settingsProps = (section: SettingsPanel) => ({
    id: panelId + section,
    expanded: settings === section,
    toggle: () => setOpenSettings(settings === section ? null : section),
  });
  useEffect(() => {
    const strip = timeline.current;
    const selectedButton = strip?.children[index];
    if (!strip?.clientWidth || !selectedButton) return;
    const viewport = strip.getBoundingClientRect();
    const item = selectedButton.getBoundingClientRect();
    if (item.left < viewport.left)
      strip.scrollLeft += item.left - viewport.left - 3;
    else if (item.right > viewport.right)
      strip.scrollLeft += item.right - viewport.right + 3;
  }, [shot?.id, index, panel]);
  const key = JSON.stringify(value);
  const ratio = value.aspectRatio ?? defaultAspectRatio;
  const canClear = !!(
    shot ||
    value.music ||
    value.voiceover ||
    value.name !== defaultProjectName ||
    ratio !== defaultAspectRatio ||
    script ||
    voice !== "marin"
  );
  const canCrop = shot?.fit === "cover" && !!assets[shot.assetId]?.url;
  const editingCrop = mode === "crop" && canCrop;
  const previewProject: VideoProject | undefined = !shot
    ? undefined
    : mode === "cut"
      ? value
      : {
          schemaVersion: 1,
          name: "Shot preview",
          aspectRatio: value.aspectRatio,
          shots: [shot],
        };
  // Starting another shot or cut gets its own media and playhead. Edits to
  // the current shots keep the preview mounted while their replacement loads.
  const previewSubject = JSON.stringify([
    mode === "cut" ? "cut" : "photo",
    previewProject?.shots.map((s) => [s.id, s.assetId]),
  ]);
  const firstPreviewShot = previewProject?.shots[0];
  const exported =
    finished?.key === key && finished.engine === engine
      ? finished.video
      : undefined;
  useEffect(() => () => finished?.video.dispose?.(), [finished]);
  useEffect(
    () => () => {
      job.current?.abort();
    },
    [],
  );
  const change = (
    next: VideoProject,
    narration?: DraftHistoryEntry["narration"],
  ) => {
    const previous = { project: latest.current, selected: shot?.id, narration };
    setHistory((h) => [...h.slice(-19), previous]);
    latest.current = next;
    onChange(next);
    setError("");
  };
  function patch(changes: Partial<Shot>) {
    if (mode === "crop" && changes.fit === "contain") setMode("photo");
    change({
      ...value,
      shots: value.shots.map((s) =>
        s.id === shot?.id ? { ...s, ...changes } : s,
      ),
    });
  }
  function removePhoto() {
    if (!shot) return;
    const shots = value.shots.filter((candidate) => candidate.id !== shot.id);
    change({ ...value, shots });
    select(shots[Math.min(index, shots.length - 1)]?.id);
    if (!shots.length || editingCrop) setMode("photo");
    if (!shots.length) setMobilePanel("storyboard");
  }
  function clearProject() {
    job.current?.abort();
    job.current = null;
    setRendering(false);
    setActivity("");
    setFinished(undefined);
    change(createEmptyProject(), { script, voice });
    select(undefined);
    setMode("photo");
    setMobilePanel("storyboard");
    setScript("");
    setVoice("marin");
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
    // importPhotos returns a whole project, so it may only start an empty one.
    const importWhole =
      Boolean(host.importPhotos) && latest.current.shots.length === 0;
    if (!(importWhole || host.upload) || !files.length) return;
    if (files.length + latest.current.shots.length > MAX_SHOTS) {
      setError("A cut can contain up to 12 photos.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      if (importWhole) {
        setImportStatus("Importing photos…");
        const project = await host.importPhotos!(Array.from(files));
        change(project);
        select(project.shots[0]?.id);
        setMode("photo");
        setMobilePanel("storyboard");
        return;
      }
      const upload = host.upload!;
      const added: Shot[] = [];
      const failed: string[] = [];
      for (const [index, file] of Array.from(files).entries()) {
        setImportStatus(`Importing photo ${index + 1} of ${files.length}`);
        try {
          const a = await upload(file);
          // getRandomValues is also available on local-network HTTP origins.
          const id = Array.from(
            crypto.getRandomValues(new Uint8Array(16)),
            (byte) => byte.toString(16).padStart(2, "0"),
          ).join("");
          added.push(createShot(id, a.id));
        } catch (e) {
          failed.push(`${file.name} — ${(e as Error).message}`);
        }
      }
      if (!added.length) throw Error(failed.join(" · "));
      const p = latest.current;
      if (p.shots.length + added.length > MAX_SHOTS)
        throw Error("A cut can contain up to 12 photos.");
      change({ ...p, shots: [...p.shots, ...added] });
      select(added[0]!.id);
      setMode("photo");
      setMobilePanel("storyboard");
      if (failed.length) setError(failed.join(" · "));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportStatus("");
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
    if (!host.uploadAudio && !host.upload) return;
    setUploading(true);
    try {
      addTrack(
        kind,
        await (host.uploadAudio ? host.uploadAudio(file) : host.upload!(file)),
        kind === "music" ? file.name.slice(0, 300) : undefined,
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
      const video = await render(
        value,
        "export",
        controller.signal,
        (message) => {
          if (!controller.signal.aborted) setActivity(message);
        },
      );
      if (
        controller.signal.aborted ||
        currentEngine.current !== engine ||
        JSON.stringify(latest.current) !== key
      ) {
        video.dispose?.();
        return;
      }
      setFinished({ key, engine, video });
      onExport?.(video, value);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (job.current === controller) {
        job.current = null;
        setRendering(false);
        setActivity("");
      }
    }
  }
  function trackControls(kind: "music" | "voiceover", title: string) {
    const track = value[kind];
    const update = (patch: Partial<Track>) =>
      track && change({ ...value, [kind]: { ...track, ...patch } });
    return (
      <>
        {kind === "music" && musicLibrary.length > 0 && (
          <label>
            Music library
            <select
              className="sv-render-engine"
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
        {(host.uploadAudio || host.upload) && (
          <label className="sv-file">
            <Upload aria-hidden="true" />
            {track
              ? "Replace " + title.toLowerCase()
              : "Add " + title.toLowerCase()}
            <input
              aria-label={"Upload " + title.toLowerCase()}
              type="file"
              accept="audio/*,.wav,.mp3,.m4a"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void audioFile(kind, f);
              }}
            />
          </label>
        )}
      </>
    );
  }
  return (
    <div className="sv-editor" data-sv-theme={theme}>
      <header className="sv-top" inert={waitingForPhotos}>
        <div className="sv-brand">
          <span className="sv-mark">
            <Clapperboard aria-hidden="true" />
          </span>
          <span className="sv-brand-name">Simple Video</span>
        </div>
        <div className="sv-name">
          <label htmlFor={nameId}>Project</label>
          <div>
            <input
              className="sv-title"
              id={nameId}
              aria-label="Project name"
              maxLength={150}
              value={value.name}
              onChange={(e) => change({ ...value, name: e.target.value })}
              onBlur={() => {
                if (!value.name.trim())
                  change({ ...value, name: defaultProjectName });
              }}
            />
            <Pencil aria-hidden="true" />
          </div>
        </div>
        <div className="sv-actions">
          {renderMode === "both" && host.render && (
            <select
              aria-label="Render engine"
              title="Render engine"
              value={engine}
              disabled={rendering}
              onChange={(e) => {
                selectEngine(
                  e.target.value === "browser" ? "browser" : "backend",
                );
                setError("");
              }}
            >
              <option value="browser">Browser</option>
              <option value="backend">Backend</option>
            </select>
          )}
          <button
            className="sv-undo"
            disabled={!history.length}
            onClick={() => {
              const previous = history.at(-1)!;
              setHistory((h) => h.slice(0, -1));
              latest.current = previous.project;
              onChange(previous.project);
              select(previous.selected);
              if (previous.narration) {
                setScript(previous.narration.script);
                setVoice(previous.narration.voice);
              }
              setError("");
            }}
          >
            <Undo2 aria-hidden="true" />
            <span>Undo</span>
          </button>
          {showExport && (
            <button
              className="sv-primary"
              disabled={!shot || rendering || uploading || !value.name.trim()}
              onClick={() => void exportVideo()}
            >
              <FileVideo aria-hidden="true" />
              {rendering ? "Exporting…" : "Export MP4"}
            </button>
          )}
          {showExport && exported && (
            <a href={exported.url} download={(value.name || "video") + ".mp4"}>
              <Download aria-hidden="true" />
              Download MP4
            </a>
          )}
        </div>
      </header>
      {rendering && (
        <div className="sv-export-status sv-row">
          <span role="status">Export · {activity}</span>
          <button type="button" onClick={() => job.current?.abort()}>
            Cancel export
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="sv-error">
          {error}
        </p>
      )}
      <main ref={layout} className="sv-layout" data-panel={panel}>
        <section className="sv-workbench">
          <div className="sv-preview-region">
            <div className="sv-viewhead sv-preview-head">
              <h2 className="sv-section-title">Preview</h2>
              {shot && (
                <div className="sv-tabs">
                  <button
                    aria-pressed={mode !== "cut"}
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
            <EditorPreview
              key={
                engine +
                previewSubject +
                (firstPreviewShot?.lama ? "-lama" : "")
              }
              project={previewProject}
              liveShot={mode !== "cut"}
              deferRender={rendering && engine === "browser"}
              ratio={ratio}
              cropTool={
                editingCrop
                  ? {
                      change: (cropPosition) => patch({ cropPosition }),
                      done: () => setMode("photo"),
                    }
                  : undefined
              }
              render={render}
              prepareDepth={host.prepareDepth}
              photo={firstPreviewShot && assets[firstPreviewShot.assetId]?.url}
              onDropPhotos={(files) => {
                if (!uploading) void addPhotos(files);
              }}
            >
              {emptyPhotoState ?? (
                <div className="sv-empty">
                  <div className="sv-prints" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <div className="sv-invitation">
                    <h2>Start with your photos</h2>
                    <p>
                      {canImportPhotos
                        ? "Add up to 12 photos in playback order."
                        : "Select photos in your library to start a cut."}
                    </p>
                    {canImportPhotos && (
                      <button
                        className="sv-primary"
                        onClick={() => photoInput.current?.click()}
                        disabled={uploading}
                      >
                        <ImagePlus aria-hidden="true" />
                        Choose photos
                      </button>
                    )}
                  </div>
                </div>
              )}
              {importStatus && (
                <div className="sv-preview-loading" role="status">
                  <LoaderCircle aria-hidden="true" />
                  {importStatus}
                </div>
              )}
            </EditorPreview>
            <div
              className="sv-mobile-nav"
              role="group"
              aria-label="Editing panels"
            >
              {(
                [
                  ["storyboard", "Storyboard", Clapperboard],
                  ["settings", "Settings", SlidersHorizontal],
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={panel === key}
                  aria-controls={panelId + key}
                  onClick={() => {
                    if (
                      layout.current &&
                      layout.current.getBoundingClientRect().top < 0
                    )
                      layout.current.scrollIntoView({ block: "start" });
                    setMobilePanel(key);
                  }}
                >
                  <Icon aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <section
            className="sv-storyboard"
            id={panelId + "storyboard"}
            aria-label="Storyboard"
            inert={waitingForPhotos}
          >
            <div className="sv-viewhead">
              <h2 className="sv-section-title">
                Storyboard{" "}
                <small>
                  {value.shots.length} / {MAX_SHOTS}
                </small>
              </h2>
              <div className="sv-row">
                {canClear && (
                  <button
                    type="button"
                    className="sv-clear-project"
                    disabled={uploading}
                    onClick={clearProject}
                  >
                    Clear project
                  </button>
                )}
                {host.upload && value.shots.length > 0 && (
                  <button
                    disabled={uploading || value.shots.length >= MAX_SHOTS}
                    onClick={() => photoInput.current?.click()}
                  >
                    <Plus aria-hidden="true" />
                    {importStatus || "Add photos"}
                  </button>
                )}
              </div>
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
            <div className="sv-timeline" ref={timeline}>
              {!value.shots.length &&
                (canImportPhotos ? (
                  <button
                    className="sv-timeline-add"
                    disabled={uploading}
                    onClick={() => photoInput.current?.click()}
                  >
                    <Plus aria-hidden="true" /> Add photos
                  </button>
                ) : (
                  <span className="sv-timeline-empty">No shots yet</span>
                ))}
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
                  <img
                    src={
                      assets[s.assetId]?.thumbnailUrl ?? assets[s.assetId]?.url
                    }
                    alt=""
                    draggable={false}
                    loading="lazy"
                    decoding="async"
                  />
                  <span>
                    {String(i + 1).padStart(2, "0")}{" "}
                    <b>{Number((s.frames / FPS).toFixed(2))}s</b>
                  </span>
                </button>
              ))}
            </div>
            {shot && (
              <div
                className="sv-shot-actions"
                role="group"
                aria-label="Selected photo actions"
              >
                <small>
                  Shot {index + 1} of {value.shots.length}
                </small>
                {value.shots.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => move(shot.id, index - 1)}
                    >
                      Move earlier
                    </button>
                    <button
                      type="button"
                      disabled={index === value.shots.length - 1}
                      onClick={() => move(shot.id, index + 1)}
                    >
                      Move later
                    </button>
                  </>
                )}
                <button type="button" onClick={removePhoto}>
                  <Trash2 aria-hidden="true" />
                  Remove photo
                </button>
              </div>
            )}
          </section>
        </section>
        <aside
          id={panelId + "settings"}
          aria-label="Video settings"
          inert={waitingForPhotos}
        >
          <div className="sv-viewhead">
            <h2 className="sv-section-title">Settings</h2>
            {shot && (
              <small>
                {index + 1} of {value.shots.length}
              </small>
            )}
          </div>
          <SettingsSection
            title="Framing & timing"
            {...settingsProps("framing")}
          >
            <label>
              <span>Aspect ratio</span>
              <select
                aria-label="Aspect ratio"
                value={ratio}
                onChange={(e) =>
                  change({
                    ...value,
                    aspectRatio: e.target.value as AspectRatio,
                  })
                }
              >
                {aspectRatios.map((ratio) => (
                  <option key={ratio} value={ratio}>
                    {ratio}
                  </option>
                ))}
              </select>
            </label>
            {shot && (
              <ShotFraming
                shot={shot}
                patch={patch}
                editingCrop={editingCrop}
                toggleCrop={
                  canCrop
                    ? () => setMode(editingCrop ? "photo" : "crop")
                    : undefined
                }
              />
            )}
          </SettingsSection>
          {shot && (
            <>
              <SettingsSection
                title="Camera motion"
                {...settingsProps("motion")}
              >
                <ShotMotion
                  supportsLama={host.supportsLama}
                  shot={shot}
                  patch={patch}
                  applyToAll={() =>
                    change({
                      ...value,
                      shots: value.shots.map((s) => ({
                        ...s,
                        frames: shot.frames,
                        direction: shot.direction,
                        intensity: shot.intensity,
                        lama: shot.lama,
                        zoom: shot.zoom,
                        pan: shot.pan,
                        fit: shot.fit,
                      })),
                    })
                  }
                />
              </SettingsSection>
              <SettingsSection title="Text overlay" {...settingsProps("text")}>
                <ShotText shot={shot} patch={patch} />
              </SettingsSection>
            </>
          )}
          {(supportsAudioUpload || musicLibrary.length > 0 || value.music) && (
            <SettingsSection title="Music" {...settingsProps("music")}>
              {trackControls("music", "Music")}
            </SettingsSection>
          )}
          {(supportsAudioUpload || host.narrate || value.voiceover) && (
            <SettingsSection title="Voiceover" {...settingsProps("voiceover")}>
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
                      onChange={(e) =>
                        setVoice(e.target.value as Speech["voice"])
                      }
                    >
                      {voices.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {narrationLimit
                      ? `Up to ${narrationLimit} minutes per calendar month.`
                      : "Uses your OpenAI API key."}{" "}
                    The voice is AI-generated.
                  </p>
                  <button
                    disabled={uploading || !script.trim()}
                    onClick={() => void speak()}
                  >
                    {uploading ? "Working…" : "Generate voiceover"}
                  </button>
                </details>
              )}
            </SettingsSection>
          )}
        </aside>
      </main>
    </div>
  );
}
