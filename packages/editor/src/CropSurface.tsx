import { useEffect, useRef, useState, type PointerEvent } from "react";
import { centerCrop, type CropPosition } from "@simple-post/video-core";

export function objectPosition(position: CropPosition = centerCrop) {
  return `${position.x * 100}% ${position.y * 100}%`;
}

type Drag = {
  id: number;
  startX: number;
  startY: number;
  position: CropPosition;
  overflowX: number;
  overflowY: number;
};
const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function CropSurface({
  photo,
  position = centerCrop,
  onChange,
  onDone,
}: {
  photo: string;
  position?: CropPosition;
  onChange: (position: CropPosition) => void;
  onDone: () => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<CropPosition>();
  useEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, []);

  function overflow() {
    const source = image.current;
    if (!source?.naturalWidth || !surface.current) return;
    const frame = surface.current.getBoundingClientRect();
    const scale = Math.max(
      frame.width / source.naturalWidth,
      frame.height / source.naturalHeight,
    );
    return {
      overflowX: Math.max(0, source.naturalWidth * scale - frame.width),
      overflowY: Math.max(0, source.naturalHeight * scale - frame.height),
    };
  }
  function pointerPosition(event: PointerEvent, start: Drag): CropPosition {
    return {
      x:
        start.overflowX > 0.5
          ? clamp(
              start.position.x -
                (event.clientX - start.startX) / start.overflowX,
            )
          : start.position.x,
      y:
        start.overflowY > 0.5
          ? clamp(
              start.position.y -
                (event.clientY - start.startY) / start.overflowY,
            )
          : start.position.y,
    };
  }
  function commit(next: CropPosition) {
    if (next.x !== position.x || next.y !== position.y) onChange(next);
  }
  function stop(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDraft(undefined);
  }
  return (
    <div
      ref={surface}
      className="sv-crop"
      tabIndex={0}
      role="group"
      aria-label="Reposition photo"
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Escape"
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        const size = overflow();
        if (!size) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          id: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          position,
          ...size,
        };
      }}
      onPointerMove={(e) => {
        if (drag.current?.id === e.pointerId)
          setDraft(pointerPosition(e, drag.current));
      }}
      onPointerUp={(e) => {
        if (drag.current?.id !== e.pointerId) return;
        commit(pointerPosition(e, drag.current));
        stop(e);
      }}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          onDone();
          return;
        }
        const size = overflow();
        if (
          !size ||
          !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
        )
          return;
        e.preventDefault();
        const step = e.shiftKey ? 0.1 : 0.02;
        const dx =
          e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
        const dy =
          e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
        commit({
          x: clamp(position.x + (size.overflowX > 0.5 ? dx : 0)),
          y: clamp(position.y + (size.overflowY > 0.5 ? dy : 0)),
        });
      }}
    >
      <img
        ref={image}
        src={photo}
        alt=""
        draggable={false}
        style={{
          objectFit: "cover",
          objectPosition: objectPosition(draft ?? position),
        }}
      />
    </div>
  );
}
