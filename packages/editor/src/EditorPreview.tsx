import { useEffect, useRef, useState, type ReactNode } from "react";
import { FPS, totalFrames, type VideoProject } from "@simple-post/video-core";
import type { VideoHost, VideoResult } from "./index.js";

type Take = { revision: string; video: VideoResult };

export function EditorPreview({
  project,
  host,
  photo,
  onDropPhotos,
  children,
}: {
  project?: VideoProject;
  host: VideoHost;
  photo?: string;
  onDropPhotos: (files: FileList) => void;
  children: ReactNode;
}) {
  const [shown, setShown] = useState<Take>();
  const [rendered, setRendered] = useState<Take>();
  const [failure, setFailure] = useState<{
    revision: string;
    message: string;
  }>();
  const [attempt, retry] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const recipe = JSON.stringify(project);
  const revision = attempt + ":" + recipe;
  const incoming =
    rendered?.revision === revision &&
    shown?.revision !== revision &&
    failure?.revision !== revision
      ? rendered
      : undefined;
  const error = failure?.revision === revision ? failure.message : undefined;

  useEffect(() => {
    if (!recipe) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const video = await host.render(
          JSON.parse(recipe),
          "preview",
          controller.signal,
          () => {},
        );
        if (!controller.signal.aborted) {
          setFailure(undefined);
          setRendered({ revision, video });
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
  }, [host, recipe, revision]);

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
          <div className="sv-frame">
            {!shown && photo && (
              <img
                src={photo}
                alt="Selected photo"
                style={{ objectFit: project.shots[0].fit }}
              />
            )}
            {[shown, incoming].map((take) => {
              if (!take) return null;
              const visible = take === shown;
              return (
                <video
                  key={take.revision}
                  ref={visible ? player : undefined}
                  playsInline
                  preload="auto"
                  controls={visible}
                  aria-hidden={!visible}
                  aria-label={visible ? "Video preview" : undefined}
                  src={take.video.url}
                  onLoadedData={(e) => {
                    if (visible) return;
                    const next = e.currentTarget;
                    const time = Math.min(
                      player.current?.currentTime ?? 0,
                      next.duration - 1 / FPS,
                    );
                    if (time > 0) next.currentTime = time;
                    else reveal(take, next);
                  }}
                  onSeeked={(e) => {
                    if (!visible) reveal(take, e.currentTarget);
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
      <div className="sv-status" aria-live="polite">
        <span>
          {!project
            ? "No shots yet"
            : error
              ? "Preview unavailable"
              : shown?.revision === revision
                ? "Ready to play"
                : shown
                  ? "Updating preview…"
                  : "Rendering preview…"}
        </span>
        <span>
          {new Date(seconds * 1000).toISOString().slice(14, 19)} · 9∶16 · 30 fps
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
