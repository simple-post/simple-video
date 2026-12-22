import { prepareUpload } from "./photo-upload.js";
import React, { useState, useMemo, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  VideoEditor,
  type EditorAsset,
  type EditorTheme,
  type RenderEngine,
  type RenderMode,
  type VideoHost,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";
import {
  createEmptyProject,
  videoProjectSchema,
  type VideoProject,
} from "@simple-post/video-core";

const draftKey = "simple-video.studio.v1";
function playgroundMode(value: string | null): RenderMode {
  return value === "browser" || value === "backend" ? value : "both";
}
function restore(): {
  project: VideoProject;
  assets: Record<string, EditorAsset>;
} {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) ?? "null");
    if (
      saved?.project?.shots.length === 0 ||
      videoProjectSchema.safeParse(saved?.project).success
    ) {
      // Older drafts already have the full-size media URL. The server can make
      // their thumbnails on demand too.
      for (const shot of saved.project.shots) {
        const asset = saved.assets[shot.assetId];
        if (asset && !asset.thumbnailUrl)
          asset.thumbnailUrl = asset.url + "?thumbnail=1";
      }
      return saved;
    }
  } catch {}
  return { project: createEmptyProject(), assets: {} };
}
async function request(path: string, options?: RequestInit) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) {
    const type = new Headers(options?.headers).get("Content-Type") ?? "";
    if (response.status === 400 && /^image\/hei[cf]/.test(type))
      throw Error(
        "This HEIC photo could not be opened. Choose a JPEG or PNG copy.",
      );
    throw Error(data.error ?? "Request failed.");
  }
  return data;
}
const post = (path: string, data: unknown, signal?: AbortSignal) =>
  request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Simple-Video": "1" },
    body: JSON.stringify(data),
    signal,
  });
async function waitForJob(
  path: string,
  input: unknown,
  signal: AbortSignal,
  onProgress: (message: string) => void,
) {
  let job = await post(path, input, signal);
  while (job.state !== "ready") {
    if (job.state === "failed") throw Error(job.error);
    onProgress(
      job.progress ??
        (job.state === "queued"
          ? "Waiting in processing queue"
          : "Preparing media"),
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    signal.throwIfAborted();
    job = await request(path + "/" + job.id, { signal });
  }
  return job;
}
function Studio() {
  const [serverMode, setServerMode] = useState<RenderMode>();
  const [configError, setConfigError] = useState("");
  const [mode, setMode] = useState(() =>
    playgroundMode(new URL(location.href).searchParams.get("render")),
  );
  const [initialEngine] = useState<RenderEngine>(() =>
    new URL(location.href).searchParams.get("engine") === "browser"
      ? "browser"
      : "backend",
  );
  useEffect(() => {
    const controller = new AbortController();
    request("api/config", { signal: controller.signal })
      .then(({ renderMode }) => setServerMode(renderMode))
      .catch(() => {
        if (!controller.signal.aborted)
          setConfigError("Could not load the playground settings.");
      });
    return () => controller.abort();
  }, []);
  const [theme, setTheme] = useState<EditorTheme>(() =>
    new URL(location.href).searchParams.get("theme") === "simple-photo"
      ? "simple-photo"
      : "simple-post",
  );
  function previewTheme(next: EditorTheme) {
    const url = new URL(location.href);
    if (next === "simple-post") url.searchParams.delete("theme");
    else url.searchParams.set("theme", next);
    window.history.replaceState(window.history.state, "", url);
    setTheme(next);
  }
  const [initial] = useState(restore);
  const [project, setProject] = useState(initial.project);
  const [assets, setAssets] = useState(initial.assets);
  const [musicLibrary, setMusicLibrary] = useState<EditorAsset[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request("api/music", { signal: controller.signal })
      .then((tracks: EditorAsset[]) => {
        setMusicLibrary(tracks);
        setAssets((old) => ({
          ...old,
          ...Object.fromEntries(tracks.map((track) => [track.id, track])),
        }));
      })
      .catch(() => {}); // Uploaded tracks stay available if the optional catalog is offline.
    return () => controller.abort();
  }, []);
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ project, assets }));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [assets, project]);
  const host = useMemo<VideoHost>(() => {
    function remember(asset: EditorAsset) {
      setAssets((old) => ({ ...old, [asset.id]: asset }));
      return asset;
    }
    return {
      upload: async (file) => {
        const body = await prepareUpload(file);
        const a = await request("api/assets", {
          method: "POST",
          headers: {
            "Content-Type": body.type,
            "X-Simple-Video": "1",
          },
          body,
        });
        return remember({ ...a, name: file.name });
      },
      narrate: async (input) =>
        remember({
          ...(await post("api/narration", input)),
          name: "AI narration · " + input.voice,
        }),
      supportsLama: true,
      prepareDepth: async (assetId, signal, onProgress, lama) =>
        (await waitForJob("api/depth", { assetId, lama }, signal, onProgress))
          .url,
      render: async (project, profile, signal, onProgress) => {
        const job = await waitForJob(
          "api/renders",
          { project, profile },
          signal,
          onProgress,
        );
        return { url: job.url, poster: job.poster, credits: job.credits };
      },
    };
  }, []);
  return (
    <div className="studio-shell" data-sv-theme={theme}>
      {configError && <p role="alert">{configError}</p>}
      {storageError && (
        <p role="alert">This browser could not save the draft.</p>
      )}
      {serverMode && (
        <VideoEditor
          theme={theme}
          host={host}
          musicLibrary={musicLibrary}
          value={project}
          onChange={setProject}
          assets={assets}
          renderMode={serverMode === "both" ? mode : serverMode}
          defaultRenderEngine={initialEngine}
        />
      )}
      <footer className="studio-appearance">
        {serverMode === "both" && (
          <label>
            Allowed render engines
            <select
              value={mode}
              onChange={(e) => {
                const next = playgroundMode(e.target.value);
                const url = new URL(location.href);
                if (next === "both") url.searchParams.delete("render");
                else url.searchParams.set("render", next);
                history.replaceState(history.state, "", url);
                setMode(next);
              }}
            >
              <option value="both">Browser and backend</option>
              <option value="browser">Browser only</option>
              <option value="backend">Backend only</option>
            </select>
          </label>
        )}
        <label>
          Playground theme
          <select
            value={theme}
            onChange={(e) =>
              previewTheme(
                e.target.value === "simple-photo"
                  ? "simple-photo"
                  : "simple-post",
              )
            }
          >
            <option value="simple-post">Simple Post</option>
            <option value="simple-photo">Simple Photo</option>
          </select>
        </label>
      </footer>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
