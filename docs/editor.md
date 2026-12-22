# Photo editor, browser playground and narration

Embedded editors can pass `showExport={false}` to `VideoEditor` when the host saves a project for later rendering. This hides Export MP4 and Download MP4 while keeping Full cut preview available. Standalone export is enabled by default.

## Start the playground

From a checkout, run `npm ci` and `npm run dev` with Node.js 24+, FFmpeg and ffprobe on PATH. Open the printed address, normally `http://127.0.0.1:4173`. On later runs `npm run playground` starts the built app. For real depth parallax, use the same [renderer setup](setup.md) as the CLI. Set **Parallax direction** to **Off** to try zoom, pan or a still shot before installing DepthFlow. The server never substitutes another motion engine.

1. Choose photos or drop them onto the preview. Choose the video’s **Aspect ratio** in **Framing & timing**. The initial duration is two seconds per shot. Drag storyboard thumbnails or use **Move earlier** and **Move later**. Repeating an image creates an independent shot. Select a thumbnail and choose **Remove photo** below the storyboard to remove that occurrence. **Clear project** starts an untitled cut with the default aspect ratio and clears the shots and audio. **Undo** restores either edit during the current session. Uploaded files stay in the media library.
2. For a tighter composition, open **Framing & timing**, choose **Fill frame** under **Framing**, then choose the adjacent **Adjust crop** button. Drag the photo inside the frame or use the arrow keys (Shift moves farther). Releasing the pointer saves that shot’s crop. **Center crop** restores the middle and **Done** returns to playback. **Fit whole photo** uses the entire image.
3. Under **Camera motion**, choose **Parallax direction**, **Zoom** and **Pan** independently. Combine zoom and pan for a Ken Burns move, or enable parallax as well. Choose the zoom amount and pan distance from 1–50%. Pan moves the camera in the selected direction and crops in enough to keep the frame covered. Captions stay fixed as the image moves. Scrub the shot or apply timing and motion to all shots. The selected shot plays silently in a WebGL 2 canvas. Drag the playhead or change a slider to see that frame update. **Full cut** plays a rendered MP4 of the entire timeline with music and voiceover using the selected engine.
4. Under **Text overlay**, choose Classic band, Outline, Light card, or Serif title and position the text at the top or bottom.
5. In **Music**, pick an original instrumental score in the playground or upload a track. Open **Voiceover** to add narration. The settings sidebar keeps one section open at a time. Adjust its excerpt start, volume and credit. Short music ends naturally. A voiceover starts with the video and must fit the cut. For a longer take, extend the shots or shorten the script.
6. Select **Export MP4**, then **Download MP4**. Preview and export use the selected ratio at 30 fps. The live canvas follows the displayed size and device pixel density. The native full-cut preview uses a 360-pixel short edge, the browser preview uses 720 pixels and the export uses 1080 pixels.

On a phone, use **Storyboard** and **Settings** below the preview. Swipe the storyboard to select a shot, then use **Move earlier** or **Move later** to reorder it. In **Framing & timing**, tap **Adjust crop** beside **Framing** and drag the photo with one finger. The playground shrinks large camera JPEGs to the renderer’s 2560-pixel limit when doing so saves upload bandwidth. Browsers with a HEIC decoder can import original iPhone photos.

The first parallax shot requests a depth map. The status shows when the host loads the model and estimates depth. After that, the browser uses the photo and its saved depth map to draw camera edits locally. Zoom, pan and still shots also work before a map is available when parallax is off. Live preview approximates the native camera, blurred background and caption metrics. Use **Full cut** to inspect the selected engine’s composition and hear the mix. If WebGL or its inputs are unavailable, the editor automatically requests a rendered preview and displays the reason.

The browser saves the latest cut and asset references in local storage. Source assets and results stay in `.simple-video/studio` under the directory you started the server from. Keep that folder to reopen a cut, or set `SIMPLE_VIDEO_STUDIO_DIR` before starting. The server defaults to loopback. To try it from another device on a trusted LAN, set `SIMPLE_VIDEO_HOST` to this computer’s LAN IPv4 address and `PORT=3000` before running `npm run playground`. Open the printed access link on the other device. Restarting the LAN server generates a fresh link. It uses a single render queue and file-backed output cache. Completed jobs survive a server restart. Resubmit an interrupted job to resume from cached scenes. This local app is for trusted users on their own computer.

To use an HTTPS reverse proxy, set `SIMPLE_VIDEO_PUBLIC_URL` to the exact browser address, including its trailing slash (for example `https://preview.example.com/playground/`). Forward that path and its children to the listening port, preserving the Host header and request path. Open the printed remote access link once per browser session. Its secure cookie is scoped to the playground path. The local and remote addresses share uploads and renders, and each browser keeps its own draft.

## Embed the React editor

Install the editor and project model in a React 18 or 19 app. Both packages provide browser-safe ESM entry points and TypeScript declarations.

```sh
npm install @simple-post/video-editor @simple-post/video-core
```

Install `@simple-post/video` in the Node.js backend that provides native depth and MP4 rendering. Render the editor in a React client component:

```tsx
import { useState } from "react";
import { createShot, type VideoProject } from "@simple-post/video-core";
import {
  VideoEditor,
  type EditorAsset,
  type VideoHost,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";

export function EditCut({
  photos,
  host,
}: {
  photos: EditorAsset[];
  host: VideoHost;
}) {
  const [cut, setCut] = useState<VideoProject>(() => ({
    schemaVersion: 1,
    name: "Weekend away",
    shots: photos.map((photo) => createShot(crypto.randomUUID(), photo.id)),
  }));
  return (
    <VideoEditor
      value={cut}
      onChange={setCut}
      host={host}
      assets={Object.fromEntries(photos.map((photo) => [photo.id, photo]))}
      onExport={(result, revision) => console.log(revision.name, result.url)}
    />
  );
}
```

Asset IDs are opaque alphanumeric strings that may include underscores or hyphens. The editor accepts an empty storyboard while authoring. Renderable projects contain 1–12 shots. Each shot stores its length in frames at 30 fps (15–450 frames). Persist the project on change and return authorized preview URLs in the asset map.

Implement `host.render(project, profile, signal, onProgress)` to return a promise of `{url, poster?, credits?}`. Forward the renderer’s `onStage(message)` events through `onProgress(message)` so the editor can show live preview and export progress. A host can pass `musicLibrary` for selectable audio, `narrationLimit` to show a hosted monthly AI voiceover allowance in minutes, and implement `upload(file)`, `uploadAudio(file)`, and `narrate({text, voice})`. Each returns `{id, name, url}` (plus optional `file` bytes for local audio mixing when the browser cannot fetch the audio URL directly). A host that creates a project from a whole selection can implement `importPhotos(files)` to return the imported project. The editor calls it only while the project has no shots, because the result replaces the project. Adding photos to an existing cut requires `upload(file)`. Add returned assets to the host's map. Supply an optional `thumbnailUrl` per asset to load a small image in the storyboard. Use stable host callbacks so unrelated re-renders do not restart preview requests. `onExport` receives the completed export and its project snapshot. A host decides whether to attach that result to a post draft or a photo library. `VideoPlayer` is also exported for consumers that need only playback.

For live selected-shot previews, implement the optional `host.prepareDepth(assetId, signal, onProgress)` callback. Return a URL for a grayscale image aligned with the full, oriented photo, with white representing the foreground. Both URLs must allow browser texture loading (same origin or anonymous CORS). On a Node host, `preparePhotoDepth(photoPath, cacheRoot, onProgress)` from `@simple-post/video/renderer` returns the processed PNG. Reuse the cache root passed to `renderProject` and serve the map through the same media authorization as the photo. Hosts providing only `render` continue to get native MP4 previews.

The playground demonstrates HTTP transport. An MCP host can implement the same interface with tool calls, keep the project revision on its own backend and pass short-lived media URLs to the widget. Backend hosts can import `renderProject` from `@simple-post/video/renderer`, supply authorized local file paths for the project's asset IDs (and an explicit `parallaxEngine: "cpu"` when running without DepthFlow), and collect its MP4, poster, validation report and credits. Serialize jobs that share a cache directory. Native dependencies and OpenAI credentials belong in that process.

## Choose where video renders

The playground exposes **Allowed render engines** in its footer. Choose both to show the **Render engine** selector beside **Export MP4**. That selector controls both **Full cut** and **Export MP4**. The shot scrubber can still draw the current photo in WebGL with either export engine. Set `SIMPLE_VIDEO_RENDER_MODE=browser` when starting the playground to disable the backend render endpoint, or use `backend` to offer only native rendering. The default `both` lets users choose. The playground URL accepts `?engine=browser` to start with the browser engine selected.

For embedding, set `<VideoEditor renderMode="browser" … />` for browser-only rendering, `renderMode="backend"` for the supplied `host.render` callback, or `renderMode="both"` for an editor selector. `defaultRenderEngine` sets the initial selection when both are available. Embeddings default to backend rendering for compatibility. A browser-only host can omit `render` and supply `prepareDepth` when it offers parallax. Flat motion works without a depth service.

Browser rendering draws the existing WebGL camera at the target size and encodes a frame-accurate H.264 MP4 with WebCodecs. It draws captions into the frames and mixes music and voiceover locally. It uses native AAC when available and loads a WebAssembly AAC encoder otherwise. The browser needs a secure context, WebGL 2 and H.264 encoding at the selected resolution. Asset URLs must be same-origin or allow CORS. Browser output uses a blob URL. For a strict CSP, allow `blob:` in `media-src` and follow the AAC extension’s worker and WebAssembly instructions if using its fallback. A capability failure is shown in the editor. Users who have both engines can explicitly switch to the backend. [AAC fallback and CSP](https://mediabunny.dev/guide/extensions/aac-encoder)

The `onExport` result includes `file` as a Blob for browser exports. Use that Blob to save the MP4 to a draft or gallery. The editor manages the preview and download URLs. The browser camera and DepthFlow can frame parallax differently. Review the full cut with the same engine you plan to export with.

## Editor appearance

`VideoEditor` defaults to the Simple Post palette. Pass `theme="simple-photo"` for the light workspace with black highlights. The playground opens in Simple Post and lets you switch using **Playground theme**. The light preview also opens directly at `/?theme=simple-photo`. Both previews use the same local draft.

The theme is local to each editor instance. Import the editor stylesheet once, then set any of these CSS variables on a wrapper to match the host. For example, a Simple Post integration can follow the existing application tokens:

```css
.post-composer {
  --sv-background: var(--background);
  --sv-accent: var(--primary);
  --sv-on-accent: var(--primary-foreground);
}
```

| Tokens                                            | Where they apply                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| `--sv-background`, `--sv-surface`, `--sv-control` | Workspace, panels and form fields                                             |
| `--sv-foreground`, `--sv-muted`, `--sv-border`    | Text, secondary labels and dividers                                           |
| `--sv-accent`, `--sv-on-accent`                   | Primary actions, selected shots, focus rings and text on highlighted controls |
| `--sv-danger`                                     | Error messages                                                                |
| `--sv-font-sans`, `--sv-font-mono`                | Interface text and timeline labels                                            |

The preset also selects the color scheme for native controls. The theme affects the editing interface. Preview and export use the colors in the video project.

## Render an editor project from the CLI

`simple-video schema --editor --json` returns the complete project/file schema. The same shot model drives both preview and export. Save the following as `cut.json` next to `photo.jpg`:

```json
{
  "project": {
    "schemaVersion": 1,
    "name": "Afternoon",
    "aspectRatio": "4:5",
    "shots": [
      {
        "id": "first",
        "assetId": "photo",
        "frames": 60,
        "direction": "left",
        "intensity": 0.105,
        "zoom": { "direction": "in", "amount": 0.12 },
        "pan": { "direction": "right", "amount": 0.08 },
        "fit": "cover",
        "cropPosition": { "x": 0.8, "y": 0.5 },
        "caption": "Afternoon",
        "captionStyle": "card",
        "captionPosition": "bottom"
      }
    ]
  },
  "files": { "photo": "photo.jpg" }
}
```

```sh
simple-video compose cut.json --preview --output preview.mp4
simple-video compose cut.json --output afternoon.mp4
```

`project.aspectRatio` accepts `9:16`, `3:4`, `4:5`, `1:1`, `4:3` and `16:9`. The default is `9:16`. For a cover shot, `cropPosition` expresses a fraction of the available image overflow on each axis. Zero shows the left or top edge, one shows the right or bottom edge, and the default `{ "x": 0.5, "y": 0.5 }` centers the crop. Each shot can frame the same asset differently. Contain mode keeps the crop stored for switching back to cover.

Each shot can independently set `zoom.direction` (in, out, off) and `pan.direction` (left, right, up, down, off). Both effects are optional. Their `amount` is a fraction from 0.01 to 0.5. A pan of 0.1 travels 10% of the frame. Set the shot’s `direction` to `"still"` to disable parallax while using these effects.

`files` resolves relative to the project file. Use a new output filename for each export. A soundtrack or voiceover uses an entry under `project.music` or `project.voiceover`, for example `{"assetId":"voice","startSeconds":0,"gainDb":0}`, and a corresponding file mapping. Playgrounds and product hosts supply IDs and use their own file resolver. Existing generation templates and `simple-video.json` recipes still use `plan` and `create`.

To use the playground’s original music, run `simple-video music playful --output music.wav --json --no-input` (or choose `suspense`). Use the returned `output` in the file map and `credit` in the music track. The CLI and playground synthesize the same 30-second WAV for each preset.

## Agent image generation and optional voiceover

An agent with access to an image tool can generate the stills, save the files, and use `init --agent-image PATH` once for each shot. `plan` reports `imageSource: "local"`, `imageOrigin: "agent"` and zero paid image requests. Run `create` directly. Camera photos use `--photo`. To have the CLI itself generate pictures instead, use `--prompt` and explicitly authorize the OpenAI generation with `create --execute`.

Voice generation is independent of the image source. It reads a configured OpenAI key only when requested. A recording you already have can be used directly.

```sh
simple-video narrate --text "We arrived just before sundown." --voice marin --output voice.wav
simple-video narrate --text "We arrived just before sundown." --voice marin --output voice.wav --execute
simple-video init ./evening --agent-image ./dusk.png --duration 6 --voiceover ./voice.wav
simple-video --project ./evening create --id dusk --output ./export
```

The first command reports the requested take. The second makes one paid request using the [OpenAI Realtime API](https://developers.openai.com/api/docs/guides/realtime-conversations) and saves a 24 kHz mono WAV. Review the spoken words, especially names and numbers. Disclose that the voice is AI-generated when sharing. In the editor, **Generate AI voiceover** performs this step explicitly. The local host caches successful takes by script, model and voice. Preview and export always reuse the selected WAV. A partial response fails the take. Check provider usage after an interrupted request before generating it again.

## LaMa layers

Set `"lama": true` on a moving shot or choose **Camera motion → Parallax rendering → LaMa · Refined edges**. Apply to all copies the selection. Still shots ignore it. Generated background details are estimates and can be inaccurate around fine shapes.

Hosts opt in with `supportsLama: true`. Forward the fourth argument of `prepareDepth(assetId, signal, progress, lama)` to `preparePhotoDepth(path, root, onStage, lama)` on the trusted server. Cache the returned PNG separately for each mode and photo. In LaMa mode the two equal halves contain RGB near depth, far depth and foreground coverage, followed by the repaired RGB background. Return it unchanged. The atlas contains image content and needs the same access controls as the photo. The native renderer uses the same layers and a CPU compositor. Provision weights with `simple-video setup --lama-only` or call `installLama()` from `@simple-post/video/renderer` during service setup.
