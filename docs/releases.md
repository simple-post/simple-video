# npm releases

Package: **`@simple-post/video`**. Executable: **`simple-video`**. Repository: `simple-post/simple-video`.

The process mirrors [`simple-post/core`](https://github.com/simple-post/core/blob/main/.github/workflows/release.yml): a release tag triggers GitHub Actions, the tag must match the public workspace package versions, checks/tests run, and npm publishes using its GitHub OIDC trusted publisher. No long-lived npm token is stored in GitHub.

## Workspace releases

The root is a private npm workspace. The three release artifacts are `@simple-post/video-core`, `@simple-post/video-editor` and the existing CLI `@simple-post/video`. The library packages and CLI share a version. The CLI keeps the `simple-video` executable name.

For a new package name, publish its first public version from the CI-tested tarball with a maintainer account. Once that version is visible on npm, configure its publisher. Replace `PACKAGE` with its scoped name.

```sh
npm trust github PACKAGE --repo simple-post/simple-video --file release.yml --allow-publish --yes
npm trust list PACKAGE
```

Release a new version through CI within two days to activate the trusted publisher. For an existing package with an active publisher, start with the version bump below. [npm trusted publisher activation](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry)

A staged version reserves its version number. If the intended first version is already staged, approve that tested tarball on npm, then configure the publisher on the public package. Rejecting a new package’s only staged version can remove its placeholder and its publisher settings.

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
