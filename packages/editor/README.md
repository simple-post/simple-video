# @simple-post/video-editor

A controlled React photo-to-video editor and player. Import `VideoEditor`, pass a `VideoProject`, an asset map, `onChange`, and a stable `host`. Import `@simple-post/video-editor/style.css` for the responsive layout. Implement optional `host.prepareDepth(assetId, signal, onProgress)` to enable live WebGL 2 shot playback and scrubbing. It returns an aligned grayscale depth-map URL. The backend engine uses `host.render` for full-cut playback and export. Optional upload and narration callbacks enable those controls. React and React DOM are peer dependencies.

Use `renderMode="browser"` for WebCodecs MP4 export in the browser or `renderMode="both"` to show an engine selector when a backend `host.render` callback is supplied. The default is `renderMode="backend"`. Browser exports provide a Blob in `onExport` so the host can save or upload the MP4. [Browser prerequisites and host configuration](https://github.com/simple-post/simple-video/blob/main/docs/editor.md#choose-where-video-renders)

The default `theme="simple-post"` uses the dark Simple Post palette. Set `theme="simple-photo"` for a light workspace with black controls. Override `--sv-accent` and `--sv-on-accent` on a parent element to supply a brand color and its text color.

The stylesheet bundles the Inter and JetBrains Mono Latin fonts with their SIL Open Font Licenses in `assets/`. The empty editor illustration uses a crop of a NASA photograph. [Apollo 11 lunar horizon](https://science.nasa.gov/resource/apollo-11-view-of-moon-limb-with-earth-on-the-horizon/).

See the [integration example and host contract](https://github.com/simple-post/simple-video/blob/main/docs/editor.md#embed-the-react-editor) and the [standalone browser host](https://github.com/simple-post/simple-video/tree/main/apps/playground).
