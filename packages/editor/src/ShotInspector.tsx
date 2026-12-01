import { directions, FPS, type Shot } from "@simple-post/video-core";
const labels: Record<Shot["direction"], string> = {
  right: "Pan right",
  left: "Pan left",
  "diagonal-forward": "Diagonal forward",
  "diagonal-back": "Diagonal back",
  still: "Still",
};

export function ShotInspector({
  shot,
  index,
  count,
  move,
  remove,
  patch,
  applyToAll,
}: {
  shot: Shot;
  index: number;
  count: number;
  move: (index: number) => void;
  remove: () => void;
  patch: (changes: Partial<Shot>) => void;
  applyToAll: () => void;
}) {
  return (
    <section className="sv-inspect">
      <div className="sv-row">
        <button disabled={index <= 0} onClick={() => move(index - 1)}>
          Move earlier
        </button>
        <button disabled={index === count - 1} onClick={() => move(index + 1)}>
          Move later
        </button>
        <button onClick={remove}>Remove</button>
      </div>
      <label>
        Duration (seconds)
        <input
          key={shot.id + "-" + shot.frames}
          type="number"
          min=".5"
          max="15"
          step="any"
          defaultValue={Number((shot.frames / FPS).toFixed(3))}
          onBlur={(e) => {
            const n = Math.min(
              450,
              Math.max(15, Math.round(Number(e.target.value) * FPS)),
            );
            if (n !== shot.frames) patch({ frames: n });
          }}
        />
      </label>
      <div className="sv-tabs">
        {[1, 2, 4].map((t) => (
          <button
            key={t}
            aria-pressed={shot.frames === t * FPS}
            onClick={() => patch({ frames: t * FPS })}
          >
            {t}s
          </button>
        ))}
      </div>
      <label>
        Parallax direction
        <select
          value={shot.direction}
          onChange={(e) =>
            patch({ direction: e.target.value as Shot["direction"] })
          }
        >
          {directions.map((d) => (
            <option key={d} value={d}>
              {labels[d]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Motion intensity <span>{shot.intensity.toFixed(3)}</span>
        <input
          disabled={shot.direction === "still"}
          type="range"
          min=".01"
          max=".5"
          step=".005"
          value={shot.intensity}
          onChange={(e) => patch({ intensity: Number(e.target.value) })}
        />
      </label>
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
      <button onClick={applyToAll}>Apply timing and motion to all</button>
      <label>
        Text overlay
        <textarea
          maxLength={300}
          value={shot.caption}
          placeholder="Add a caption"
          onChange={(e) => patch({ caption: e.target.value })}
        />
      </label>
      <label>
        Text position
        <select
          value={shot.captionPosition}
          onChange={(e) =>
            patch({
              captionPosition: e.target.value as Shot["captionPosition"],
            })
          }
        >
          <option value="top">Top</option>
          <option value="bottom">Bottom</option>
        </select>
      </label>
    </section>
  );
}
