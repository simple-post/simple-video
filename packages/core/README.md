# @simple-post/video-core

TypeScript project types, runtime schemas and frame-based timeline functions for Simple Video. Start an empty editor draft with `createEmptyProject()`. Create shots with `createShot(shotId, assetId)`, validate a saved cut with `videoProjectSchema.parse(value)`, and resolve its length with `totalFrames(project)`. The package runs in browsers and Node.js.

See the [project format and CLI example](https://github.com/simple-post/simple-video/blob/main/docs/editor.md#render-an-editor-project-from-the-cli).
