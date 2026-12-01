# Architecture

The npm workspace contains a portable project schema, React editor, local browser host and a TypeScript CLI with a separately installed Python renderer. It includes reusable templates and original test fixtures.

```text
recipe JSON
    → Zod validation and deterministic image/scene plan
    → local photos OR your OpenAI image API requests
    → verified content-addressed photo cache
    → local ONNX depth inference and edge protection
    → DepthFlow subprocess (or explicitly selected CPU renderer)
    → FFmpeg composition, fixed captions and audio mixing
    → full decode / timing / codec / hash validation
    → MP4, contact sheet, run receipts and local export
```

## Package boundaries

`packages/core` defines the portable project format for UI and agents. `packages/editor` exports the controlled React component and video player. `packages/cli` owns the native pipeline, CLI and server-side narration provider. The `@simple-post/video/renderer` entry point reuses the native scene renderer and mixer for portable projects. `apps/playground` implements the local browser host and job queue. See [the editor host interface](editor.md).

## CLI modules

- `cli.ts`: commands, explicit setup approval, progress and error handling.
- `terminal.ts`: readable output, setup/content prompts, hidden key entry and explicit JSON mode for automation.
- `auth.ts`: explicit storage selection, source precedence, migration and key-free status reports.
- `auth-file.ts`: private file storage and permission checks.
- `native-credentials.ts`, `credential-worker.ts`: bounded native OS-store access, IPC-only secret transport and no silent fallback.
- `project.ts`: recipe-relative paths, project initialization and validated export.
- `spec.ts`: public schema, generic templates and deterministic storyboard expansion.
- `runner.ts`: persistent request state, budget reservations, uncertain-outcome handling, shared cache and run locking.
- `provider.ts`: OpenAI generation/editing, local image import and synthetic fixtures. Only the OpenAI provider makes paid calls.
- `runtime.ts`: verified uv bootstrap, managed Python setup, runtime locations and real graphics probe.
- `depth.ts`: pinned local Depth Anything V2 Small ONNX inference.
- `depthflow.ts`: surface renderer invocation, silhouette expansion and independent panel camera paths.
- `parallax.ts`: explicitly selected Node/CPU alternative and image fit preparation.
- `render.ts`, `soundtrack.ts`, `rerender.ts`: media composition, audio, validation and cache-only variants.
- `skills/simple-video`: portable instructions for agents invoking the same CLI as users.

DepthFlow is executed through argument arrays without a shell. The CLI does not modify its source or bundle Python wheels in the npm artifact. npm dependencies are locked; top-level Python renderer versions and the depth-model revision are pinned. Python transitive resolution and GPU drivers can still differ between machines.

Generation responses and local receipts may contain prompts and provider usage. Treat the project cache as private. Keep generated assets, credentials and runtime files outside the package and Git repository. The public npm package is `@simple-post/video`. `.github/workflows/release.yml` publishes authorized `video-v*` tags through npm trusted publishing (OIDC). See [releases](releases.md).

## Scope of this preview

The standalone playground binds to loopback. There is no production hosted renderer, general AI-video synthesis, scheduling service or social publishing inside this CLI. It produces controlled photo animations. Content selection and final review remain with the user. SimplePost handles publishing separately. Input files are local trusted project files, not a sandbox for hostile multi-tenant workloads.

The preview has macOS runtime/render verification and portable Node/FFmpeg regression tests. Cross-platform GPU validation, a frozen transitive Python lock and broader image-provider adapters remain future work.
