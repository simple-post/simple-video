import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createShot } from "@simple-post/video-core";
import { createPlayground } from "./server.mjs";

test("local browser host imports, deduplicates, renders, serves seekable MP4s and reopens finished jobs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-studio-"));
  let server;
  async function start() {
    server = await createPlayground({ root });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  }
  async function close() {
    await new Promise((resolve) => server.close(resolve));
  }
  let url = await start();
  t.after(async () => {
    await close();
    await rm(root, { force: true, recursive: true });
  });
  // Check the production bundle through the same asset route used by the browser.
  const html = await (await fetch(url)).text();
  const stylesheet = html.match(/href="([^"]+\.css)"/)?.[1];
  assert.ok(stylesheet, "the playground should link its built stylesheet");
  const css = await (await fetch(url + stylesheet)).text();
  const assets = [
    ...css.matchAll(/url\(["']?([^)"']+\.(?:woff2|webp))["']?\)/g),
  ].map((match) => match[1]);
  assert.ok(assets.some((asset) => asset.endsWith(".woff2")));
  assert.ok(assets.some((asset) => asset.endsWith(".webp")));
  for (const asset of new Set(assets)) {
    const response = await fetch(new URL(asset, url + stylesheet));
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("content-type"),
      asset.endsWith(".woff2") ? "font/woff2" : "image/webp",
    );
  }
  const headers = { "X-Simple-Video": "1", "content-type": "application/json" };
  const post = (data) =>
    fetch(url + "/api/renders", {
      method: "POST",
      headers,
      body: JSON.stringify(data),
    });
  const bytes = await sharp({
    create: { width: 120, height: 80, channels: 3, background: "#3380a0" },
  })
    .jpeg()
    .toBuffer();
  assert.equal(
    (await fetch(url + "/api/assets", { method: "POST", body: bytes })).status,
    403,
  );
  assert.equal(
    (
      await fetch(url + "/api/assets", {
        method: "POST",
        headers: { ...headers, origin: "https://another.example" },
        body: bytes,
      })
    ).status,
    403,
  );
  const asset = await (
    await fetch(url + "/api/assets", {
      method: "POST",
      headers: { ...headers, "content-type": "image/jpeg" },
      body: bytes,
    })
  ).json();
  assert.ok(asset.url, asset.error);
  const shot = {
    ...createShot("first", asset.id),
    frames: 15,
    direction: "still",
    caption: "A frame",
  };
  const project = {
    schemaVersion: 1,
    name: "Studio smoke",
    shots: [shot, { ...shot, id: "next" }],
  };
  const input = { project, profile: "preview" };
  assert.equal(
    (
      await post({
        project: { ...project, shots: [{ ...shot, assetId: "missing" }] },
        profile: "preview",
      })
    ).status,
    400,
  );
  const [first, again] = await Promise.all([post(input), post(input)]).then(
    (rs) => Promise.all(rs.map((r) => r.json())),
  );
  assert.equal(first.id, again.id);
  let result;
  for (let i = 0; i < 200; i++) {
    result = await (await fetch(url + "/api/renders/" + first.id)).json();
    if (["failed", "ready"].includes(result.state)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(result.state, "ready", result.error);
  assert.equal(result.report.frames, 30);
  assert.equal(result.report.width, 360);
  const part = await fetch(url + result.url, {
    headers: { Range: "bytes=0-31" },
  });
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 32);
  assert.equal(
    (await fetch(url + result.poster)).headers.get("content-type"),
    "image/jpeg",
  );
  await close();
  url = await start();
  assert.equal((await (await post(input)).json()).state, "ready");
});
