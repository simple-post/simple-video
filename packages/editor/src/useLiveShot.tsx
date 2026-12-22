import { Pause, Play } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { captionAppearance, FPS, type Shot } from "@simple-post/video-core";
import type { VideoHost } from "./index.js";
import { liveCamera, loadTexture } from "./live-camera.js";

function LiveCaption({ shot }: { shot: Shot }) {
  const band = useRef<HTMLDivElement>(null);
  const preset = captionAppearance[shot.captionStyle ?? "band"];
  const style = {
    "--sv-caption-background": preset.background ?? "transparent",
    "--sv-caption-color": preset.color,
    "--sv-caption-font": preset.serif ? "Georgia, serif" : "Arial, sans-serif",
    "--sv-caption-size": `${preset.scale * 100}cqmin`,
    "--sv-caption-stroke": preset.stroke ?? "transparent",
    "--sv-caption-stroke-width": preset.stroke
      ? `${preset.scale * 9}cqmin`
      : "0",
  } as CSSProperties;
  useLayoutEffect(() => {
    const element = band.current!;
    const fit = () => {
      element.style.fontSize = "";
      if (
        element.scrollHeight > element.clientHeight &&
        element.clientHeight > 0
      ) {
        const font = parseFloat(getComputedStyle(element).fontSize);
        element.style.fontSize = `${(font * element.clientHeight) / element.scrollHeight}px`;
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, [shot.caption, preset]);
  return (
    <div
      ref={band}
      className="sv-live-caption"
      data-position={shot.captionPosition}
      data-inset={preset.inset || undefined}
      style={style}
    >
      {shot.caption.trim()}
    </div>
  );
}
// EditorPreview is keyed by the selected shot/asset. Keep its GPU textures
// and clock alive across every edit to that shot, including crop mode.
export function useLiveShot(
  shot: Shot | undefined,
  photo: string | undefined,
  prepareDepth: VideoHost["prepareDepth"],
  editing: boolean,
) {
  const surface = useRef<HTMLDivElement>(null);
  const camera = useRef<ReturnType<typeof liveCamera> | null>(null);
  const [failure, setFailure] = useState("");
  const [photoReady, setPhotoReady] = useState(false);
  const [depthReady, setDepthReady] = useState(false);
  const [stage, setStage] = useState("");
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const enabled = !!(shot && photo && prepareDepth && !failure);
  const needsDepth = shot?.direction !== "still";
  const ready = photoReady && (!needsDepth || depthReady);
  const lastFrame = (shot?.frames ?? 1) - 1;
  const currentFrame = Math.min(frame, lastFrame);
  const redraw = useRef(() => {});

  useLayoutEffect(() => {
    redraw.current = () => {
      if (shot && photoReady && !editing)
        camera.current?.draw(shot, currentFrame, depthReady);
    };
    redraw.current();
  }, [shot, photoReady, editing, currentFrame, depthReady]);

  useEffect(() => {
    if (!enabled || !surface.current || !photo) return;
    const controller = new AbortController();
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Live shot preview");
    surface.current.append(canvas);
    let observer: ResizeObserver | undefined;
    const lost = () => setFailure("Graphics context lost");
    canvas.addEventListener("webglcontextlost", lost);
    setPhotoReady(false);
    setDepthReady(false);
    try {
      const renderer = liveCamera(canvas);
      camera.current = renderer;
      observer = new ResizeObserver(() => {
        renderer.resize();
        redraw.current();
      });
      observer.observe(canvas);
      renderer.resize();
      void loadTexture(photo, controller.signal)
        .then((image) => {
          if (controller.signal.aborted) return;
          renderer.upload(image, 0);
          setPhotoReady(true);
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setFailure("Could not load the photo for WebGL");
        });
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Live preview unavailable");
    }
    return () => {
      controller.abort();
      observer?.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      camera.current?.release();
      camera.current = null;
      canvas.remove();
    };
  }, [enabled, photo]);

  const assetId = shot?.assetId;
  useEffect(() => {
    if (
      !enabled ||
      !photoReady ||
      !needsDepth ||
      depthReady ||
      !prepareDepth ||
      !assetId
    )
      return;
    const controller = new AbortController();
    setStage("Preparing depth map");
    void prepareDepth(
      assetId,
      controller.signal,
      (message) => {
        if (!controller.signal.aborted) setStage(message);
      },
      shot?.lama,
    )
      .then(async (url) => {
        const image = await loadTexture(url, controller.signal);
        if (controller.signal.aborted) return;
        camera.current?.upload(image, 1);
        setDepthReady(true);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setFailure(
            shot?.lama
              ? "LaMa layers unavailable. Check model setup or select Standard."
              : "Could not load the depth map for WebGL",
          );
      });
    return () => controller.abort();
  }, [
    enabled,
    photoReady,
    needsDepth,
    depthReady,
    prepareDepth,
    assetId,
    shot?.lama,
    photo,
  ]);

  useEffect(() => {
    setFrame((f) => Math.min(f, lastFrame));
  }, [lastFrame]);
  useEffect(() => {
    if (!enabled || editing || !ready) setPlaying(false);
  }, [enabled, editing, ready]);
  const clock = useRef({ frame: 0, time: 0 });
  useEffect(() => {
    if (!playing || !enabled || editing || !ready) return;
    const start = clock.current;
    let request = 0;
    const tick = (now: number) => {
      const next =
        start.frame +
        Math.max(0, Math.floor(((now - start.time) * FPS) / 1000));
      setFrame(Math.min(next, lastFrame));
      if (next >= lastFrame + 1) setPlaying(false);
      else request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    const visibility = () => {
      if (document.hidden) setPlaying(false);
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      cancelAnimationFrame(request);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [playing, enabled, editing, ready, lastFrame]);

  return {
    enabled,
    failure,
    photoReady,
    ready,
    status: !photoReady
      ? "Loading photo for live preview"
      : !ready
        ? stage || "Preparing depth map"
        : "Live preview",
    view: enabled && (
      <div
        className="sv-live-view"
        style={{ visibility: editing || !photoReady ? "hidden" : "visible" }}
      >
        <div ref={surface} className="sv-live-surface" />
        {shot.caption.trim() && <LiveCaption shot={shot} />}
      </div>
    ),
    controls: enabled && !editing && (
      <div className="sv-live-controls">
        <button
          type="button"
          disabled={!ready}
          aria-label={playing ? "Pause preview" : "Play preview"}
          onClick={() => {
            if (!playing) {
              clock.current = {
                frame: currentFrame >= lastFrame ? 0 : currentFrame,
                time: performance.now(),
              };
              setFrame(clock.current.frame);
            }
            setPlaying(!playing);
          }}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <input
          aria-label="Shot playhead"
          type="range"
          min="0"
          max={lastFrame}
          step="1"
          value={currentFrame}
          aria-valuetext={`${(currentFrame / FPS).toFixed(2)} seconds`}
          disabled={!ready}
          onChange={(event) => {
            setPlaying(false);
            setFrame(Number(event.currentTarget.value));
          }}
        />
        <output aria-hidden="true">{(currentFrame / FPS).toFixed(1)}s</output>
      </div>
    ),
  };
}
