import { Crop, Info } from "lucide-react";
import { useId, useState } from "react";
import {
  captionStyles,
  directions,
  FPS,
  type CaptionStyle,
  type Shot,
} from "@simple-post/video-core";
const labels: Record<Shot["direction"], string> = {
  right: "Right",
  left: "Left",
  "diagonal-forward": "Diagonal forward",
  "diagonal-back": "Diagonal back",
  still: "Off",
};

const captionLabels: Record<CaptionStyle, string> = {
  band: "Classic band",
  outline: "Outline",
  card: "Light card",
  title: "Serif title",
};

function DepthInfo() {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span
      className="sv-depth-info"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label="About parallax depth maps"
        aria-describedby={id}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <Info aria-hidden="true" />
      </button>
      <span id={id} role="tooltip" hidden={!open}>
        The first parallax render saves a depth map for this photo. Later edits
        reuse it.
      </span>
    </span>
  );
}

function MotionAmount({
  label,
  value,
  change,
}: {
  label: string;
  value: number;
  change: (value: number) => void;
}) {
  const percent = Math.round(value * 100);
  return (
    <label>
      {label} <span>{percent}%</span>
      <input
        type="range"
        min="1"
        max="50"
        step="1"
        value={percent}
        aria-valuetext={percent + "%"}
        onChange={(event) => change(Number(event.target.value) / 100)}
      />
    </label>
  );
}

type ShotControls = { shot: Shot; patch: (changes: Partial<Shot>) => void };

export function ShotFraming({
  shot,
  patch,
  editingCrop,
  toggleCrop,
}: ShotControls & { editingCrop: boolean; toggleCrop?: () => void }) {
  return (
    <>
      <div className="sv-framing-controls">
        <label>
          Framing
          <select
            value={shot.fit}
            onChange={(e) => patch({ fit: e.target.value as Shot["fit"] })}
          >
            <option value="cover">Fill frame</option>
            <option value="contain">Fit whole photo</option>
          </select>
        </label>
        {toggleCrop && (
          <button type="button" aria-pressed={editingCrop} onClick={toggleCrop}>
            <Crop aria-hidden="true" />
            Adjust crop
          </button>
        )}
      </div>
      <label className="sv-duration">
        Duration
        <span>
          <input
            key={shot.id + "-" + shot.frames}
            type="number"
            aria-label="Duration (seconds)"
            min=".5"
            max="15"
            step="any"
            defaultValue={Number((shot.frames / FPS).toFixed(3))}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            onBlur={(event) => {
              const input = event.currentTarget;
              const seconds = input.valueAsNumber;
              const frames = Number.isFinite(seconds)
                ? Math.min(450, Math.max(15, Math.round(seconds * FPS)))
                : shot.frames;
              input.value = String(Number((frames / FPS).toFixed(3)));
              if (frames !== shot.frames) patch({ frames });
            }}
          />
          <span aria-hidden="true">s</span>
        </span>
      </label>
    </>
  );
}

export function ShotMotion({
  supportsLama,
  shot,
  patch,
  applyToAll,
}: ShotControls & { supportsLama?: boolean; applyToAll: () => void }) {
  return (
    <>
      <div className="sv-parallax-direction">
        <label>
          Parallax direction
          <select
            value={shot.direction}
            onChange={(event) =>
              patch({ direction: event.target.value as Shot["direction"] })
            }
          >
            {directions.map((direction) => (
              <option key={direction} value={direction}>
                {labels[direction]}
              </option>
            ))}
          </select>
        </label>
        <DepthInfo />
      </div>
      {shot.direction !== "still" && (supportsLama || shot.lama) && (
        <label>
          Parallax rendering
          <select
            value={shot.lama ? "lama" : "standard"}
            onChange={(event) => patch({ lama: event.target.value === "lama" })}
          >
            <option value="standard">Standard</option>
            <option value="lama" disabled={!supportsLama}>
              LaMa · Refined edges
            </option>
          </select>
          {shot.lama && (
            <small>
              Rebuilds hidden background details. The first preview takes
              longer.
            </small>
          )}
        </label>
      )}
      {shot.direction !== "still" && (
        <label>
          Parallax intensity <span>{shot.intensity.toFixed(3)}</span>
          <input
            type="range"
            min=".01"
            max=".5"
            step=".005"
            value={shot.intensity}
            onChange={(event) =>
              patch({ intensity: Number(event.target.value) })
            }
          />
        </label>
      )}
      <div className="sv-motion-pair">
        <label>
          Zoom
          <select
            value={shot.zoom?.direction ?? "off"}
            onChange={(e) =>
              patch({
                zoom: {
                  direction: e.target.value as NonNullable<
                    Shot["zoom"]
                  >["direction"],
                  amount: shot.zoom?.amount ?? 0.15,
                },
              })
            }
          >
            <option value="off">Off</option>
            <option value="in">Zoom in</option>
            <option value="out">Zoom out</option>
          </select>
        </label>
        <label>
          Pan
          <select
            value={shot.pan?.direction ?? "off"}
            onChange={(e) =>
              patch({
                pan: {
                  direction: e.target.value as NonNullable<
                    Shot["pan"]
                  >["direction"],
                  amount: shot.pan?.amount ?? 0.15,
                },
              })
            }
          >
            <option value="off">Off</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
            <option value="up">Up</option>
            <option value="down">Down</option>
          </select>
        </label>
      </div>
      {shot.zoom && shot.zoom.direction !== "off" && (
        <MotionAmount
          label="Zoom amount"
          value={shot.zoom.amount}
          change={(amount) => patch({ zoom: { ...shot.zoom!, amount } })}
        />
      )}
      {shot.pan && shot.pan.direction !== "off" && (
        <MotionAmount
          label="Pan distance"
          value={shot.pan.amount}
          change={(amount) => patch({ pan: { ...shot.pan!, amount } })}
        />
      )}
      <button type="button" onClick={applyToAll}>
        Apply timing and motion to all
      </button>
    </>
  );
}

export function ShotText({ shot, patch }: ShotControls) {
  return (
    <>
      <label>
        Text overlay
        <textarea
          maxLength={300}
          value={shot.caption}
          placeholder="Add a caption"
          onChange={(e) => patch({ caption: e.target.value })}
        />
      </label>
      <div className="sv-motion-pair">
        <label>
          Text style
          <select
            value={shot.captionStyle ?? "band"}
            onChange={(event) =>
              patch({ captionStyle: event.target.value as CaptionStyle })
            }
          >
            {captionStyles.map((style) => (
              <option key={style} value={style}>
                {captionLabels[style]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Text position
          <select
            value={shot.captionPosition}
            onChange={(event) =>
              patch({
                captionPosition: event.target.value as Shot["captionPosition"],
              })
            }
          >
            <option value="top">Top</option>
            <option value="bottom">Bottom</option>
          </select>
        </label>
      </div>
    </>
  );
}
