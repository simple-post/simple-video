import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyPublished } from "./verify-published.mjs";

const [action, directory, metadata] = process.argv.slice(2);
const packs = JSON.parse(readFileSync(metadata, "utf8"));
const names = [
  "@simple-post/video-core",
  "@simple-post/video-editor",
  "@simple-post/video",
];
const artifacts = names.map((name) => {
  const pack = packs.find((item) => item.name === name);
  assert.ok(
    pack?.integrity && pack?.filename,
    "Missing packed artifact for " + name,
  );
  return { ...pack, path: resolve(directory, pack.filename) };
});
if (action === "smoke") {
  const [core, editor, cli] = artifacts;
  execFileSync(
    process.execPath,
    ["scripts/smoke-package.mjs", cli.path, core.path, editor.path],
    { stdio: "inherit" },
  );
} else if (action === "publish" && process.env.DIST_TAG) {
  for (const pack of artifacts) {
    const registry = await fetch(
      "https://registry.npmjs.org/" +
        encodeURIComponent(pack.name) +
        "/" +
        encodeURIComponent(pack.version),
      { signal: AbortSignal.timeout(15000) },
    );
    if (registry.status === 404) {
      execFileSync(
        "npm",
        [
          "publish",
          pack.path,
          "--access",
          "public",
          "--tag",
          process.env.DIST_TAG,
        ],
        { stdio: "inherit" },
      );
    } else if (!registry.ok)
      throw Error(
        "Registry preflight failed for " +
          pack.name +
          " (HTTP " +
          registry.status +
          ")",
      );
    await verifyPublished(pack.name, pack.version, pack.integrity, {
      log: console.error,
    });
    console.log("Verified " + pack.name + "@" + pack.version);
  }
} else throw Error("Expected smoke or publish with DIST_TAG.");
