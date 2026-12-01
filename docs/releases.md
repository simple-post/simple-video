# npm releases

Package: **`@simple-post/video`**. Executable: **`simple-video`**. Repository: `simple-post/simple-video`.

The process mirrors [`simple-post/core`](https://github.com/simple-post/core/blob/main/.github/workflows/release.yml): a release tag triggers GitHub Actions, the tag must match the public workspace package versions, checks/tests run, and npm publishes using its GitHub OIDC trusted publisher. No long-lived npm token is stored in GitHub.

## Workspace releases

The root is a private npm workspace. The three release artifacts are `@simple-post/video-core`, `@simple-post/video-editor` and the existing CLI `@simple-post/video`. The library packages and CLI share a version. The CLI keeps the `simple-video` executable name.

Configure the repository's `release.yml` OIDC trusted publisher for each package. New npm package names may need maintainer bootstrap before trusted publishing is available. Perform that setup for the two libraries before the first release tag. The existing CLI has its own publisher configuration. [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/)

1. Update all three package versions, the exact internal core dependency in the CLI and editor, and the playground's three workspace dependency versions. Run `npm install --package-lock-only`, update the changelog and run `npm run release:check`. Commit the updated manifests, lockfile and changelog.
2. Push the reviewed release commit to main and tag it `video-v<version>`. Prereleases such as `video-v1.1.0-beta.1` select the corresponding dist-tag.
3. CI validates the tag and workspace versions, runs tests and native credential-store checks, builds the three npm tarballs and installs them together in a fresh directory. It exercises the CLI, locally renders a video, exports the bundled skill and imports the renderer and React packages. It publishes the tested artifacts in dependency order and verifies registry integrity for each. A repeated workflow verifies any version already present before continuing.
4. Verify installation of the CLI and both browser packages from npm. A version on main is not proof that it has shipped. The root `skills/simple-video` directory stays directly installable from GitHub.

| Tag                   | npm dist-tag |
| --------------------- | ------------ |
| `video-v0.1.0`        | `latest`     |
| `video-v0.2.0-beta.1` | `beta`       |
| `video-v0.2.0-rc.0`   | `rc`         |
| `video-v0.2.0-0`      | `next`       |

Numeric or unsupported prerelease channels fall back to `next`. A prerelease named `latest` also falls back to `next`. Malformed versions and tag/package mismatches fail before publication. Build metadata in release versions is not supported.

Install a prerelease with `npm install -g @simple-post/video@beta`.

## Failure recovery

- **Tag/version mismatch:** correct the package version before creating a new release tag. Do not edit a published tag.
- **ENEEDAUTH/E404 during CI publish:** check the exact package, GitHub repository and `release.yml` trusted-publisher fields, allowed direct-publish action and activation expiry. `npm whoami` cannot validate OIDC publishing permissions.
- **2FA prompt during the first local publication:** complete npm's browser/OTP flow; CI releases use OIDC after configuration.
- **Version already exists:** inspect the registry's artifact/integrity first. Never assume a failed post-publish verification means the publish itself failed. Re-run installation/verification without publishing again, or release a new version after a real code change.
- **Packaging check fails:** repair missing CLI/skill/docs files or remove private/media/runtime files; rebuild before publishing. `npm pack` alone does not prove the executable works.
- **npm 12.0.0 provenance error:** the workflow deliberately pins npm 11.16.0, matching core's known working publishing setup. Change this pin only after testing the replacement.
