#!/usr/bin/env bash
set -euo pipefail

security create-keychain -p synthetic-ci-password "$RUNNER_TEMP/simple-video-test.keychain-db"
security default-keychain -s "$RUNNER_TEMP/simple-video-test.keychain-db"
security unlock-keychain -p synthetic-ci-password "$RUNNER_TEMP/simple-video-test.keychain-db"
security set-keychain-settings -lut 21600 "$RUNNER_TEMP/simple-video-test.keychain-db"
node scripts/test-native-store.mjs
