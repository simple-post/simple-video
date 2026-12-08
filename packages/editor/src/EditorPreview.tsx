import { LoaderCircle, Maximize, Minimize, Play } from "lucide-react";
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
import type { RenderVideo, VideoHost, VideoResult } from "./index.js";

import { CropSurface, objectPosition } from "./CropSurface.js";
import { useLiveShot } from "./useLiveShot.js";
type Take = { revision: string; framing: string; video: VideoResult };

export function EditorPreview({
  project,
  liveShot,
  deferRender,
  ratio,
  cropTool,
  render,
  prepareDepth,
  photo,
  onDropPhotos,
  children,
}: {
  project?: VideoProject;
  liveShot: boolean;
  deferRender: boolean;
  ratio: AspectRatio;
  cropTool?: { change: (position: CropPosition) => void; done: () => void };
  render: RenderVideo;
  prepareDepth?: VideoHost["prepareDepth"];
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
  const pendingPlayer = useRef<HTMLVideoElement>(null);
  const monitor = useRef<HTMLDivElement>(null);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    setCanFullscreen(document.fullscreenEnabled);
    const sync = () =>
      setFullscreen(document.fullscreenElement === monitor.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const owned = useRef(new Set<VideoResult>());
  useEffect(() => {
    const results = owned.current;
    return () => {
      for (const result of results) result.dispose?.();
      results.clear();
    };
  }, []);
  useEffect(() => {
    for (const result of owned.current) {
      if (shown?.video === result || rendered?.video === result) continue;
      result.dispose?.();
      owned.current.delete(result);
    }
  }, [shown, rendered]);
  const [waitingForPlay, setWaitingForPlay] = useState<string>();
  const [tapToStart, setTapToStart] = useState<string>();
  const first = project?.shots[0];
  const size = videoDimensions(ratio, "preview");
  const framing = JSON.stringify([ratio, first?.cropPosition ?? centerCrop]);
  const editing = !!cropTool;
  const live = useLiveShot(
    first,
    photo,
    liveShot ? prepareDepth : undefined,
    editing,
  );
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
  const preparing =
    project &&
    !editing &&
    !error &&
    (live.enabled
      ? !live.ready && live.status
      : !deferRender &&
        shown?.revision !== revision &&
        (!incoming || waitingForPlay !== incoming.revision) &&
        (progress?.revision === revision
          ? progress.message
          : "Rendering preview…"));

  useEffect(() => {
    if (editing) {
      player.current?.pause();
      return;
    }
    if (
      !recipe ||
      live.enabled ||
      deferRender ||
      rendered?.revision === revision
    )
      return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const video = await render(
          JSON.parse(recipe),
          "preview",
          controller.signal,
          (message) => {
            if (!controller.signal.aborted) setProgress({ revision, message });
          },
        );
        if (!controller.signal.aborted) {
          if (video.dispose) owned.current.add(video);
          setProgress({ revision, message: "Loading video preview" });
          setFailure(undefined);
          setRendered({ revision, framing, video });
        } else video.dispose?.();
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
  }, [
    render,
    recipe,
    revision,
    framing,
    editing,
    live.enabled,
    deferRender,
    rendered?.revision,
  ]);

  // Keep the outgoing element on screen until the replacement has decoded
  // a frame at the current playhead. Reuse the preloaded element on promotion.
  function reveal(take: Take, next: HTMLVideoElement) {
    if (next.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
      setTapToStart(take.revision);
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

  const takes = live.enabled ? [] : [shown, incoming];
  const seconds = project ? totalFrames(project) / FPS : 0;
  return (
    <>
      <div
        ref={monitor}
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
            {!editing &&
              (live.enabled ? !live.photoReady : !shown || holdPhoto) &&
              photo && (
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
            {live.view}
            {takes.map((take) => {
              if (!take) return null;
              // Mobile browsers can defer decoding until the user presses Play.
              // Expose the first playable result as soon as its URL is available.
              const firstTake = !shown && take === incoming;
              const visible =
                firstTake || (take === shown && !editing && !holdPhoto);
              return (
                <video
                  key={take.revision}
                  ref={take === shown ? player : pendingPlayer}
                  playsInline
                  preload="auto"
                  controls={visible && tapToStart !== take.revision}
                  aria-hidden={!visible}
                  aria-label={visible ? "Video preview" : undefined}
                  poster={take.video.poster ?? photo}
                  src={take.video.url}
                  onPlay={() => setTapToStart(undefined)}
                  onLoadedMetadata={(e) => {
                    if (take === shown) return;
                    const next = e.currentTarget;
                    const previous = player.current;
                    if (!previous) {
                      // iOS can stop at metadata until a tap. The native player
                      // can already show the rendered poster and accept Play.
                      reveal(take, next);
                      return;
                    }
                    if (next.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
                      return;
                    setWaitingForPlay(take.revision);
                    const time = Math.min(
                      previous.currentTime,
                      next.duration - 1 / FPS,
                    );
                    if (time > 0) next.currentTime = time;
                    else if (previous.paused && take.video.poster) {
                      const poster = new Image();
                      poster.src = take.video.poster;
                      void poster
                        .decode()
                        .then(() => {
                          if (
                            pendingPlayer.current === next &&
                            previous.paused &&
                            previous.currentTime === 0
                          )
                            reveal(take, next);
                        })
                        .catch(() => {});
                    }
                  }}
                  onLoadedData={(e) => {
                    setTapToStart((current) =>
                      current === take.revision ? undefined : current,
                    );
                    if (take === shown) return;
                    const next = e.currentTarget;
                    const time = Math.min(
                      player.current?.currentTime ?? 0,
                      next.duration - 1 / FPS,
                    );
                    if (next.seeking) return;
                    if (time > 0 && Math.abs(next.currentTime - time) > 1 / FPS)
                      next.currentTime = time;
                    else reveal(take, next);
                  }}
                  onSeeked={(e) => {
                    if (
                      take !== shown &&
                      e.currentTarget.readyState >=
                        HTMLMediaElement.HAVE_CURRENT_DATA
                    )
                      reveal(take, e.currentTarget);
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
            {!live.enabled &&
              !editing &&
              !holdPhoto &&
              shown &&
              tapToStart === shown.revision && (
                <button
                  type="button"
                  className="sv-play-preview"
                  aria-label="Play preview"
                  onClick={() => {
                    const video = player.current;
                    if (video)
                      void video.play().catch(() => setTapToStart(undefined));
                  }}
                >
                  <Play aria-hidden="true" fill="currentColor" />
                </button>
              )}
            {preparing && (
              <div
                className="sv-preview-loading"
                role="status"
                aria-atomic="true"
              >
                <LoaderCircle aria-hidden="true" />
                <span>{preparing}</span>
              </div>
            )}
          </div>
        ) : (
          children
        )}
        {project && canFullscreen && !editing && (
          <button
            type="button"
            className="sv-preview-fullscreen"
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen preview"}
            title={fullscreen ? "Exit fullscreen" : "Fullscreen preview"}
            onClick={() => {
              const change = fullscreen
                ? document.exitFullscreen()
                : monitor.current?.requestFullscreen();
              void change?.catch(() => {});
            }}
          >
            {fullscreen ? (
              <Minimize aria-hidden="true" />
            ) : (
              <Maximize aria-hidden="true" />
            )}
          </button>
        )}
      </div>
      {live.controls}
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
      <div className="sv-status">
        <span>
          {editing
            ? "Adjusting crop"
            : live.enabled
              ? live.ready
                ? live.status
                : ""
              : !project
                ? "No shots yet"
                : error
                  ? "Preview unavailable"
                  : shown?.revision === revision
                    ? "Ready to play"
                    : shown
                      ? "Updating preview…"
                      : "Rendering preview…"}
        </span>
        {live.failure && !editing && (
          <span>Rendered preview · {live.failure}</span>
        )}
        <span>
          {new Date(seconds * 1000).toISOString().slice(14, 19)} · {ratio} · 30
          fps
        </span>
      </div>
      {!live.enabled &&
        incoming &&
        waitingForPlay === incoming.revision &&
        !error && (
          <button
            type="button"
            onClick={() => {
              const next = pendingPlayer.current;
              if (!next) return;
              player.current?.pause();
              void next
                .play()
                .then(() => {
                  if (pendingPlayer.current === next) reveal(incoming, next);
                })
                .catch(() => {});
            }}
          >
            Play updated preview
          </button>
        )}
      {!live.enabled && error && (
        <p className="sv-error" role="alert">
          {error}{" "}
          <button onClick={() => retry((n) => n + 1)}>Retry preview</button>
        </p>
      )}
    </>
  );
}
