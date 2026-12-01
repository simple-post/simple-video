import React, { useState, useMemo, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  VideoEditor,
  type EditorAsset,
  type VideoHost,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";
import { videoProjectSchema, type VideoProject } from "@simple-post/video-core";

const draftKey = "simple-video.studio.v1";
const empty: VideoProject = {
  schemaVersion: 1,
  name: "Untitled cut",
  shots: [],
};
function restore(): {
  project: VideoProject;
  assets: Record<string, EditorAsset>;
} {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) ?? "null");
    if (
      saved?.project?.shots.length === 0 ||
      videoProjectSchema.safeParse(saved?.project).success
    )
      return saved;
  } catch {}
  return { project: empty, assets: {} };
}
async function request(path: string, options?: RequestInit) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error ?? "Request failed.");
  return data;
}
const post = (path: string, data: unknown, signal?: AbortSignal) =>
  request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Simple-Video": "1" },
    body: JSON.stringify(data),
    signal,
  });
function Studio() {
  const [initial] = useState(restore);
  const [project, setProject] = useState(initial.project);
  const [assets, setAssets] = useState(initial.assets);
  const [musicLibrary, setMusicLibrary] = useState<EditorAsset[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    request("/api/music", { signal: controller.signal })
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
        const a = await request("/api/assets", {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Simple-Video": "1",
          },
          body: file,
        });
        return remember({ ...a, name: file.name });
      },
      narrate: async (input) =>
        remember({
          ...(await post("/api/narration", input)),
          name: "AI narration · " + input.voice,
        }),
      render: async (project, profile, signal, onProgress) => {
        let job = await post("/api/renders", { project, profile }, signal);
        while (job.state !== "ready") {
          if (job.state === "failed") throw Error(job.error);
          onProgress(job.progress ?? "Queued");
          await new Promise((resolve) => setTimeout(resolve, 350));
          signal.throwIfAborted();
          job = await request("/api/renders/" + job.id, { signal });
        }
        return { url: job.url, poster: job.poster, credits: job.credits };
      },
    };
  }, []);
  return (
    <>
      {storageError && (
        <p role="alert">This browser could not save the draft.</p>
      )}
      <VideoEditor
        host={host}
        musicLibrary={musicLibrary}
        value={project}
        onChange={setProject}
        assets={assets}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
