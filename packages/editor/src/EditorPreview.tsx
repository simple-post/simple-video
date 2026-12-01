import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  FPS,
  totalFrames,
  centerCrop,
  videoDimensions,
  type AspectRatio,
  type CropPosition,
  type VideoProject,
} from "@simple-post/video-core";
import type { VideoHost, VideoResult } from "./index.js";

import { CropSurface, objectPosition } from "./CropSurface.js";
type Take = { revision: string; framing: string; video: VideoResult };

export function EditorPreview({
  project,
  ratio,
  cropTool,
  host,
  photo,
  onDropPhotos,
  children,
}: {
  project?: VideoProject;
  ratio: AspectRatio;
  cropTool?: { change: (position: CropPosition) => void; done: () => void };
  host: VideoHost;
  photo?: string;
  onDropPhotos: (files: FileList) => void;
  children: ReactNode;
}) {
  const [shown, setShown] = useState<Take>();
  const [rendered, setRendered] = useState<Take>();
  const [progress, setProgress] = useState<{
    revision: string;
    message: string;
  }>();
  const [failure, setFailure] = useState<{
    revision: string;
    message: string;
  }>();
  const [attempt, retry] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const first = project?.shots[0];
  const size = videoDimensions(ratio, "preview");
  const framing = JSON.stringify([ratio, first?.cropPosition ?? centerCrop]);
  const editing = !!cropTool;
  const holdPhoto =
    !!photo && project?.shots.length === 1 && shown?.framing !== framing;
  const recipe = JSON.stringify(project);
  const revision = attempt + ":" + recipe;
  const incoming =
    !editing &&
    rendered?.revision === revision &&
    shown?.revision !== revision &&
    failure?.revision !== revision
      ? rendered
      : undefined;
  const error = failure?.revision === revision ? failure.message : undefined;

  useEffect(() => {
    if (editing) {
      player.current?.pause();
      return;
    }
    if (!recipe) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const video = await host.render(
          JSON.parse(recipe),
          "preview",
          controller.signal,
          (message) => {
            if (!controller.signal.aborted) setProgress({ revision, message });
          },
        );
        if (!controller.signal.aborted) {
          setProgress({ revision, message: "Loading video preview" });
          setFailure(undefined);
          setRendered({ revision, framing, video });
        }
      } catch (e) {
        if (!controller.signal.aborted)
          setFailure({
            revision,
            message: e instanceof Error ? e.message : String(e),
          });
      }
    }, 400);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [host, recipe, revision, framing, editing]);

  // Keep the outgoing element on screen until the replacement has decoded
  // a frame at the current playhead. Reuse the preloaded element on promotion.
  function reveal(take: Take, next: HTMLVideoElement) {
    const previous = player.current;
    if (previous) {
      next.muted = previous.muted;
      next.volume = previous.volume;
      next.playbackRate = previous.playbackRate;
      if (!previous.paused && !previous.ended) {
        previous.pause();
        void next.play().catch(() => {}); // The browser may require a new play gesture.
      }
    }
    setShown(take);
  }

  const seconds = project ? totalFrames(project) / FPS : 0;
  return (
    <>
      <div
        className="sv-monitor"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDropPhotos(e.dataTransfer.files);
        }}
      >
        {project ? (
          <div
            className="sv-frame"
            style={
              { "--sv-frame-ratio": size.width / size.height } as CSSProperties
            }
          >
            {cropTool && photo && (
              <CropSurface
                key={ratio}
                photo={photo}
                position={first?.cropPosition}
                onChange={cropTool.change}
                onDone={cropTool.done}
              />
            )}
            {!editing && (!shown || holdPhoto) && photo && (
              <img
                src={photo}
                alt="Selected photo"
                style={{
                  objectFit: project.shots[0].fit,
                  objectPosition:
                    first?.fit === "cover"
                      ? objectPosition(first.cropPosition)
                      : "center",
                }}
              />
            )}
            {[shown, incoming].map((take) => {
              if (!take) return null;
              const visible = take === shown && !editing && !holdPhoto;
              return (
                <video
                  key={take.revision}
                  ref={take === shown ? player : undefined}
                  playsInline
                  preload="auto"
                  controls={visible}
                  aria-hidden={!visible}
                  aria-label={visible ? "Video preview" : undefined}
                  src={take.video.url}
                  onLoadedData={(e) => {
                    if (take === shown) return;
                    const next = e.currentTarget;
                    const time = Math.min(
                      player.current?.currentTime ?? 0,
                      next.duration - 1 / FPS,
                    );
                    if (time > 0) next.currentTime = time;
                    else reveal(take, next);
                  }}
                  onSeeked={(e) => {
                    if (take !== shown) reveal(take, e.currentTarget);
                  }}
                  onError={() =>
                    setFailure({
                      revision: take.revision,
                      message: "Could not load the rendered preview.",
                    })
                  }
                />
              );
            })}
          </div>
        ) : (
          children
        )}
      </div>
      {cropTool && (
        <div className="sv-crop-tools">
          <span>Drag the photo or use the arrow keys.</span>
          <div className="sv-row">
            <button
              disabled={
                (first?.cropPosition?.x ?? 0.5) === 0.5 &&
                (first?.cropPosition?.y ?? 0.5) === 0.5
              }
              onClick={() => cropTool.change(centerCrop)}
            >
              Center crop
            </button>
            <button className="sv-primary" onClick={cropTool.done}>
              Done
            </button>
          </div>
        </div>
      )}
      <div className="sv-status" aria-live="polite">
        <span>
          {editing
            ? "Adjusting crop"
            : !project
              ? "No shots yet"
              : error
                ? "Preview unavailable"
                : shown?.revision === revision
                  ? "Ready to play"
                  : progress?.revision === revision
                    ? progress.message
                    : shown
                      ? "Updating preview…"
                      : "Rendering preview…"}
        </span>
        <span>
          {new Date(seconds * 1000).toISOString().slice(14, 19)} · {ratio} · 30
          fps
        </span>
      </div>
      {error && (
        <p className="sv-error" role="alert">
          {error}{" "}
          <button onClick={() => retry((n) => n + 1)}>Retry preview</button>
        </p>
      )}
    </>
  );
}
