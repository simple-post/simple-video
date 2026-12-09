# Set up Simple Video for your user

Follow these steps on the computer where the user will make videos. Simple Video uses the local `simple-video` CLI and an agent skill. Run the steps yourself and keep the demo files where the user can open them. The README setup prompt authorizes installing the necessary dependencies. Follow your client's normal approval flow if a command requires it.

## 1. Install the CLI and check prerequisites

Check `node --version` and `npm --version`. Simple Video needs Node.js 24 or later. Check `ffmpeg -version`, `ffprobe -version`, and `ffmpeg -encoders` for `libx264`. Reuse working installations. If a prerequisite is missing, use the machine's existing version manager or package manager to install it, then check it again from the shell that will run Simple Video.

Use the current stable release of [`@simple-post/video`](https://www.npmjs.com/package/@simple-post/video). Check `npm view @simple-post/video@latest version` and `simple-video --version`. If the CLI is missing or older, install it with npm and verify the version that resolves on PATH.

```sh
npm install --global @simple-post/video@latest
simple-video --version
```

If the global npm directory is read-only or PATH still finds an older binary, run the published CLI with `npx`. Use the same prefix for each `simple-video` command below.

```sh
npx --yes --package=@simple-post/video@latest -- simple-video --version
```

If npm reports that a release is too new for the machine's minimum package age setting, report the version it blocked and keep the existing policy.

## 2. Load the video skill

Run `simple-video skill --print` and read the bundled instructions. In a client that supports agent skills, install the bundle in the client's documented user-level skills directory so future chats can find it. Run `simple-video skill --output` with the full destination path ending in `simple-video`. The command expects a new directory. Reuse an up-to-date installation. For an older installation, use the client's normal update method if available and preserve any local edits.

You can use the printed instructions in the current chat, including in clients without skill support. If your client needs a reload to detect a newly installed skill, mention that when you report setup status.

## 3. Prepare the local renderer

Run the dependency check and read its JSON output. Exit code 3 can mean a dependency is missing.

```sh
simple-video doctor --runtime-only --json --no-input
```

If `depthflowPresent` is false and the host [supports installation](setup.md#support-status), run the dry run first. Tell the user what it will download and where it will install. The managed Python runtime and model caches can use several GB. The README prompt already approves this install. If the user asked only to check their setup, stop after the dry run.

```sh
simple-video setup --runtime-only --dry-run --json --no-input
simple-video setup --runtime-only --yes --json --no-input
```

Verify the OpenGL render path whether you installed DepthFlow or reused it.

```sh
simple-video doctor --runtime-only --check-render --json --no-input
```

See [platform support and troubleshooting](setup.md#support-status) if the probe fails. If the host cannot run DepthFlow but FFmpeg is ready, you can still verify flat zoom in the next step. Tell the user that parallax is unavailable and give them the specific reason.

## 4. Render a free demo

From a new writable directory the user can access, run these commands with the included artwork. Use a fresh project directory on a new setup run. If only flat rendering is available, set `video.motion` to `"zoom"` in `demo/simple-video.json` after `init`.

```sh
simple-video init ./demo --name "Simple Video demo" --duration 2 --local --json --no-input
simple-video --project ./demo plan --json --no-input
```

Check that the plan reports `data.paidImageRequests` equal to `0`, then render with the same project.

```sh
simple-video --project ./demo create --id setup-demo --output ./exports --json --no-input
```

Verify that `data.export.video` is a readable MP4 and give the user its path and the path to `demo/simple-video.json`. If rendering fails, report the error and which setup steps succeeded. The demo and local photos use no OpenAI API key. Optional built-in image generation and voiceover use the [CLI's separate credential setup](authentication.md) when the user requests them.

The user can now ask you to make a video from a brief or local photos. Follow the Simple Video skill to plan, render and return the MP4 and editable recipe.
