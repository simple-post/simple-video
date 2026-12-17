import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { request } from "node:http";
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
  const css = await (await fetch(new URL(stylesheet, url))).text();
  const assets = [
    ...css.matchAll(/url\(["']?([^)"']+\.(?:woff2|webp))["']?\)/g),
  ].map((match) => match[1]);
  assert.ok(assets.some((asset) => asset.endsWith(".woff2")));
  assert.ok(assets.some((asset) => asset.endsWith(".webp")));
  for (const asset of new Set(assets)) {
    const response = await fetch(new URL(asset, new URL(stylesheet, url)));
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
  const thumb = await fetch(url + asset.thumbnailUrl);
  assert.equal(thumb.headers.get("content-type"), "image/webp");
  const metadata = await sharp(
    Buffer.from(await thumb.arrayBuffer()),
  ).metadata();
  assert.deepEqual([metadata.width, metadata.height], [288, 162]);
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

test("network access links establish a browser session before serving assets or APIs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-network-"));
  await assert.rejects(
    createPlayground({ root, bindAddress: "192.0.2.1" }),
    /access link/,
  );
  const server = await createPlayground({ root, accessToken: "test-link" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { force: true, recursive: true });
  });
  const url = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(url + "/api/music")).status, 403);
  const start = await fetch(url + "/?access=test-link", { redirect: "manual" });
  assert.equal(start.status, 303);
  assert.equal(start.headers.get("location"), "/");
  const session = start.headers.get("set-cookie");
  assert.match(session, /HttpOnly; SameSite=Strict/);
  const cookie = session.split(";")[0];
  assert.equal((await fetch(url, { headers: { cookie } })).status, 200);
  assert.equal(
    (
      await fetch(url + "/api/renders", {
        method: "POST",
        headers: {
          cookie,
          origin: "https://another.example",
          "x-simple-video": "1",
        },
      })
    ).status,
    403,
  );
});

test("a tunnel mounts the editor, assets and API under its exact HTTPS URL", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-tunnel-"));
  const origin = "https://preview.example.com";
  const server = await createPlayground({
    root,
    publicAccess: { url: origin + "/playground/", token: "remote-test" },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { force: true, recursive: true });
  });
  const remote = (path, headers = {}, method = "GET", data) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.address().port,
          path,
          method,
          headers: { host: "preview.example.com", ...headers },
        },
        (res) => {
          const parts = [];
          res.on("data", (part) => parts.push(part));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(parts),
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(data);
    });
  // A proxy that replaces Host with the loopback address must still require login.
  assert.equal(
    (await fetch("http://127.0.0.1:" + server.address().port + "/api/music"))
      .status,
    403,
  );
  assert.equal((await remote("/api/music")).status, 404);
  assert.equal((await remote("/playground/api/music")).status, 403);
  const login = await remote("/playground/?access=remote-test");
  assert.equal(login.status, 303);
  assert.equal(login.headers.location, "/playground/");
  const session = login.headers["set-cookie"][0];
  assert.match(session, /Path=\/playground\/; Secure/);
  const cookie = session.split(";")[0];
  const html = await remote("/playground/", { cookie });
  assert.equal(html.status, 200);
  const script = html.body.toString().match(/src="([^"]+\.js)"/)[1];
  assert.equal(
    (
      await remote(new URL(script, origin + "/playground/").pathname, {
        cookie,
      })
    ).status,
    200,
  );
  const headers = {
    cookie,
    origin,
    "x-simple-video": "1",
    "content-type": "image/png",
  };
  const path = "/playground/api/assets";
  assert.equal(
    (
      await remote(
        path,
        { ...headers, origin: "https://other.example" },
        "POST",
      )
    ).status,
    403,
  );
  const png = await sharp({
    create: { width: 10, height: 10, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const upload = await remote(path, headers, "POST", png);
  assert.equal(upload.status, 200);
  const asset = JSON.parse(upload.body);
  assert.equal(asset.url, "/playground/media/" + asset.id);
  assert.equal(asset.thumbnailUrl, asset.url + "?thumbnail=1");
  assert.equal((await remote(asset.thumbnailUrl)).status, 403);
  assert.equal(
    (await remote(asset.thumbnailUrl, { cookie })).headers["content-type"],
    "image/webp",
  );
  assert.equal((await remote(asset.url, { cookie })).status, 200);
});

test("depth requests share work, reuse the saved texture after restart, and accept only photos", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "simple-video-depth-"));
  const png = await sharp({
    create: { width: 10, height: 6, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  const gate = Promise.withResolvers();
  let calls = 0,
    server,
    url;
  async function start() {
    server = await createPlayground({
      root,
      prepareDepth: async (_photo, _cache, stage) => {
        calls++;
        stage("Preparing depth edges");
        await gate.promise;
        return png;
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = "http://127.0.0.1:" + server.address().port;
  }
  const close = () => new Promise((resolve) => server.close(resolve));
  t.after(async () => {
    gate.resolve();
    await close();
    await rm(root, { recursive: true, force: true });
  });
  await start();
  const headers = { "x-simple-video": "1", "content-type": "application/json" };
  const requestDepth = (assetId) =>
    fetch(url + "/api/depth", {
      method: "POST",
      headers,
      body: JSON.stringify({ assetId }),
    });
  const audio = (await (await fetch(url + "/api/music")).json())[0];
  assert.equal((await requestDepth(audio.id)).status, 400);
  const a = await (
    await fetch(url + "/api/assets", {
      method: "POST",
      headers: { ...headers, "content-type": "image/png" },
      body: png,
    })
  ).json();
  const [first, second] = await Promise.all([
    requestDepth(a.id),
    requestDepth(a.id),
  ]).then((rs) => Promise.all(rs.map((r) => r.json())));
  assert.equal(first.id, second.id);
  gate.resolve();
  let job;
  for (let i = 0; i < 100; i++) {
    job = await (await fetch(url + "/api/depth/" + first.id)).json();
    if (job.state === "ready") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(job.state, "ready", job.error);
  assert.deepEqual(
    Buffer.from(await (await fetch(url + job.url)).arrayBuffer()),
    png,
  );
  await close();
  await start();
  assert.equal((await (await requestDepth(a.id)).json()).url, job.url);
  assert.equal(calls, 1);
});

test("host-managed cuts can hide MP4 export independently of preview", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { VideoEditor } = await import("@simple-post/video-editor");
  const { createEmptyProject } = await import("@simple-post/video-core");
  const render = (showExport) =>
    renderToStaticMarkup(
      createElement(VideoEditor, {
        value: { ...createEmptyProject(), shots: [createShot("first", "a")] },
        assets: { a: { id: "a", name: "A", url: "https://example.org/a.jpg" } },
        host: {},
        onChange() {},
        renderMode: "browser",
        showExport,
      }),
    );
  assert.match(render(), /Export MP4/);
  const embedded = render(false);
  assert.doesNotMatch(embedded, /Export MP4|Download MP4/);
  assert.match(embedded, /Full cut/);
});
