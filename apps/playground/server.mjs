import http from "node:http";
import { isIPv4 } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  writeFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import { videoProjectSchema, speechSchema } from "@simple-post/video-core";
import {
  renderProject,
  preparePhotoDepth,
  LAMA_VERSION,
  DEPTH_VERSION,
  RENDER_VERSION,
  musicPresets,
  presetWav,
} from "@simple-post/video/renderer";
import { generateNarration, speechModel } from "@simple-post/video/narration";

const execute = promisify(execFile);
const ui = fileURLToPath(new URL("./dist/", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isId = (id) => /^[a-f0-9]{64}$/.test(id ?? "");
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
async function body(req, limit) {
  if (Number(req.headers["content-length"]) > limit)
    throw httpError(413, "File exceeds the upload limit.");
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw httpError(413, "File exceeds the upload limit.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
async function json(req) {
  try {
    return JSON.parse((await body(req, 64000)).toString());
  } catch (e) {
    if (e.status) throw e;
    throw httpError(400, "Invalid JSON.");
  }
}
function reply(res, data, status = 200) {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(data));
}
async function atomicSave(path, data) {
  const tmp = path + "." + randomUUID();
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
async function file(req, res, path, type) {
  const { size } = await stat(path);
  let start = 0,
    end = size - 1;
  const range = req.headers.range;
  const headers = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "private, no-cache",
  };
  if (range) {
    const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (parts && (parts[1] || parts[2])) {
      if (parts[1]) {
        start = Number(parts[1]);
        end = parts[2] ? Math.min(Number(parts[2]), end) : end;
      } else start = Math.max(0, size - Number(parts[2]));
    } else start = size;
    if (start > end || start >= size) {
      res.writeHead(416, { "content-range": "bytes */" + size });
      return res.end();
    }
    headers["content-range"] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(range ? 206 : 200, {
    ...headers,
    "content-length": end - start + 1,
  });
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(path, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}
const audioFormats = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp4": "mov",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/x-wav": "wav",
  "audio/x-m4a": "mov",
};
export async function createPlayground({
  root,
  bindAddress = "127.0.0.1",
  accessToken,
  publicAccess,
  renderMode = "both",
  render = renderProject,
  prepareDepth = preparePhotoDepth,
  narrate = generateNarration,
}) {
  if (!["browser", "backend", "both"].includes(renderMode))
    throw Error("Set SIMPLE_VIDEO_RENDER_MODE to browser, backend, or both.");
  if (!isIPv4(bindAddress) || bindAddress === "0.0.0.0")
    throw Error("Choose a specific local IPv4 address for the playground.");
  if (!bindAddress.startsWith("127.") && !accessToken)
    throw Error("A network playground requires an access link.");
  const publicUrl = publicAccess && new URL(publicAccess.url);
  if (
    publicUrl &&
    (publicUrl.protocol !== "https:" ||
      publicUrl.search ||
      publicUrl.hash ||
      publicUrl.username ||
      publicUrl.password ||
      !publicAccess.token ||
      !/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(publicUrl.pathname))
  )
    throw Error(
      "Set a public HTTPS playground URL ending in / and an access token.",
    );
  const assets = join(root, "assets"),
    jobs = join(root, "jobs");
  await Promise.all([
    mkdir(assets, { recursive: true }),
    mkdir(jobs, { recursive: true }),
  ]);
  const active = new Map(),
    speech = new Map();
  let queue = Promise.resolve();
  const assetMeta = (id) =>
    readFile(join(assets, id + ".json"), "utf8").then(JSON.parse);
  async function storeAsset(data, type) {
    const id = sha(data),
      path = join(assets, id),
      url = "/media/" + id;
    await atomicSave(path, data);
    await atomicSave(path + ".json", JSON.stringify({ type }));
    return {
      id,
      url,
      type,
      ...(type.startsWith("image/") && { thumbnailUrl: url + "?thumbnail=1" }),
    };
  }
  async function enqueue(id, perform, validate) {
    if (active.has(id)) return active.get(id);
    try {
      const saved = JSON.parse(
        await readFile(join(jobs, id + ".json"), "utf8"),
      );
      if (saved.state === "ready") return saved;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    if (validate) await validate();
    if (active.has(id)) return active.get(id);
    if (active.size >= 20)
      throw httpError(429, "Render queue is full. Try again shortly.");
    const job = { id, state: "queued" };
    active.set(id, job);
    queue = queue
      .then(async () => {
        try {
          job.state = "running";
          const result = await perform((message) => {
            job.progress = message;
          });
          delete job.progress;
          Object.assign(job, result, { state: "ready" });
        } catch (e) {
          Object.assign(job, { state: "failed", error: e.message });
        }
        await atomicSave(join(jobs, id + ".json"), JSON.stringify(job));
      })
      .catch(() => {
        job.state = "failed";
        job.error = "Could not save render.";
      })
      .finally(() => active.delete(id));
    return job;
  }
  async function startJob(project, profile) {
    const id = sha(JSON.stringify([RENDER_VERSION, project, profile]));
    const inputs = project.shots.map((s) => [s.assetId, "image/"]);
    for (const t of [project.music, project.voiceover])
      if (t) inputs.push([t.assetId, "audio/"]);
    const files = Object.create(null);
    async function validateAssets() {
      for (const [key, prefix] of inputs) {
        if (!isId(key)) throw httpError(400, "Unknown asset.");
        const meta = await assetMeta(key);
        if (!meta.type.startsWith(prefix))
          throw httpError(400, "Asset type does not match the project.");
        files[key] = join(assets, key);
      }
    }
    return enqueue(
      id,
      async (onStage) => {
        const result = await render(project, {
          root: join(root, "cache"),
          files,
          profile,
          onStage,
        });
        try {
          await copyFile(result.output, join(jobs, id + ".mp4"));
          await copyFile(result.poster, join(jobs, id + ".jpg"));
          return {
            url: "/renders/" + id + ".mp4",
            poster: "/renders/" + id + ".jpg",
            report: result.report,
            credits: result.credits,
          };
        } finally {
          await result.dispose();
        }
      },
      validateAssets,
    );
  }
  async function startDepth(assetId, lama = false) {
    if (!isId(assetId) || !(await assetMeta(assetId)).type.startsWith("image/"))
      throw httpError(400, "Choose a photo for depth estimation.");
    const id = sha(
      JSON.stringify([
        lama ? LAMA_VERSION : "live-depth-v1",
        DEPTH_VERSION,
        RENDER_VERSION,
        assetId,
      ]),
    );
    return enqueue(id, async (onStage) => {
      const png = await prepareDepth(
        join(assets, assetId),
        join(root, "cache"),
        onStage,
        lama,
      );
      return { url: (await storeAsset(png, "image/png")).url };
    });
  }
  let musicLibrary;
  async function loadMusicLibrary() {
    return Promise.all(
      Object.entries(musicPresets).map(async ([preset, name]) => {
        const asset = await storeAsset(presetWav(preset), "audio/wav");
        return { ...asset, name };
      }),
    );
  }
  return http.createServer(async (req, res) => {
    try {
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'" +
          (renderMode === "backend"
            ? ""
            : "; media-src 'self' blob:; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'"),
      );
      const host = bindAddress + ":" + req.socket.localPort;
      const throughTunnel = publicUrl && req.headers.host === publicUrl.host;
      if (!throughTunnel && req.headers.host !== host)
        throw httpError(403, "Open the address printed by Simple Video.");
      const origin = throughTunnel ? publicUrl.origin : "http://" + host;
      const base = throughTunnel ? publicUrl.pathname : "/";
      const url = new URL(req.url, origin);
      if (url.origin !== origin) throw httpError(400, "Invalid request URL.");
      if (base !== "/" && url.pathname === base.slice(0, -1)) {
        res.writeHead(308, {
          location: base + url.search,
          "cache-control": "no-store",
        });
        return res.end();
      }
      if (!url.pathname.startsWith(base))
        throw httpError(404, "Unknown resource.");
      const path = "/" + url.pathname.slice(base.length);
      const token = throughTunnel
        ? publicAccess.token
        : (accessToken ?? publicAccess?.token);
      if (token) {
        const cookieName = throughTunnel
          ? "__Secure-sv_access"
          : "sv_access_" + req.socket.localPort;
        const cookie = cookieName + "=" + token;
        if (
          req.method === "GET" &&
          path === "/" &&
          url.searchParams.get("access") === token
        ) {
          res.writeHead(303, {
            location: base,
            "set-cookie":
              cookie +
              "; HttpOnly; SameSite=Strict; Path=" +
              base +
              (throughTunnel ? "; Secure" : ""),
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          });
          return res.end();
        }
        if (!req.headers.cookie?.split(/;\s*/).includes(cookie))
          throw httpError(403, "Open the access link printed by Simple Video.");
      }
      // Assets and completed jobs are shared by every address and stored root-relative.
      // Scope the URLs when sending them to a browser under a tunnel path.
      function mediaLinks(item) {
        if (base === "/") return item;
        const result = { ...item };
        if (result.url) result.url = base + result.url.slice(1);
        if (result.thumbnailUrl)
          result.thumbnailUrl = base + result.thumbnailUrl.slice(1);
        if (result.poster) result.poster = base + result.poster.slice(1);
        return result;
      }
      if (req.method === "POST") {
        if (
          (req.headers.origin && req.headers.origin !== origin) ||
          req.headers["x-simple-video"] !== "1"
        )
          throw httpError(403, "Request must come from the playground.");
        if (path === "/api/assets") {
          const type = (req.headers["content-type"] ?? "").split(";")[0];
          const bytes = await body(req, 32 * 1024 * 1024);
          if (type.startsWith("image/")) {
            const image = sharp(bytes, { limitInputPixels: 100_000_000 }),
              metadata = await image.metadata();
            if (
              !["jpeg", "png", "webp", "heif", "avif", "tiff"].includes(
                metadata.format,
              )
            )
              throw httpError(400, "Use JPEG, PNG, WebP, AVIF or TIFF.");
            return reply(
              res,
              mediaLinks(
                await storeAsset(
                  await image
                    .rotate()
                    .resize({
                      width: 2560,
                      height: 2560,
                      fit: "inside",
                      withoutEnlargement: true,
                    })
                    .png()
                    .toBuffer(),
                  "image/png",
                ),
              ),
            );
          }
          const format = audioFormats[type];
          if (!format)
            throw httpError(415, "Use WAV, MP3, M4A, FLAC or Ogg audio.");
          const temp = join(assets, randomUUID());
          try {
            await writeFile(temp, bytes, { mode: 0o600 });
            await execute(
              "ffprobe",
              [
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-f",
                format,
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "csv=p=0",
                temp,
              ],
              { timeout: 15000 },
            ).then(({ stdout }) => {
              if (stdout.trim() !== "audio")
                throw httpError(400, "No audio track found.");
            });
          } finally {
            await unlink(temp).catch(() => {});
          }
          return reply(res, mediaLinks(await storeAsset(bytes, type)));
        }
        if (path === "/api/narration") {
          const input = speechSchema.parse(await json(req));
          const key = sha(JSON.stringify([speechModel, input]));
          const receipt = join(assets, "speech-" + key + ".json");
          try {
            return reply(
              res,
              mediaLinks(JSON.parse(await readFile(receipt, "utf8"))),
            );
          } catch (e) {
            if (e.code !== "ENOENT") throw e;
          }
          let take = speech.get(key);
          if (!take) {
            if (speech.size >= 2)
              throw httpError(429, "Another narration is being generated.");
            take = (async () => {
              const asset = await storeAsset(await narrate(input), "audio/wav");
              await atomicSave(receipt, JSON.stringify(asset));
              return asset;
            })().finally(() => speech.delete(key));
            speech.set(key, take);
          }
          return reply(res, mediaLinks(await take));
        }
        if (path === "/api/depth") {
          const { assetId, lama } = await json(req);
          return reply(
            res,
            mediaLinks(await startDepth(assetId, lama === true)),
            202,
          );
        }
        if (path === "/api/renders") {
          if (renderMode === "browser")
            throw httpError(403, "Backend rendering is disabled.");
          const data = await json(req);
          if (!["preview", "export"].includes(data.profile))
            throw httpError(400, "Unknown render profile.");
          return reply(
            res,
            mediaLinks(
              await startJob(
                videoProjectSchema.parse(data.project),
                data.profile,
              ),
            ),
            202,
          );
        }
      } else if (req.method === "GET" || req.method === "HEAD") {
        const [, area, key] = path.split("/");
        if (path === "/api/config") return reply(res, { renderMode });
        if (path === "/api/music") {
          musicLibrary ??= loadMusicLibrary().catch((e) => {
            musicLibrary = undefined;
            throw e;
          });
          return reply(res, (await musicLibrary).map(mediaLinks));
        }
        if (area === "api" && (key === "renders" || key === "depth")) {
          const id = path.split("/")[3];
          if (isId(id))
            return reply(
              res,
              mediaLinks(
                active.get(id) ??
                  JSON.parse(await readFile(join(jobs, id + ".json"), "utf8")),
              ),
            );
        }
        if (area === "media" && isId(key)) {
          const source = join(assets, key);
          const { type } = await assetMeta(key);
          if (
            url.searchParams.get("thumbnail") === "1" &&
            type.startsWith("image/")
          ) {
            const thumb = source + ".thumb.webp";
            try {
              return await file(req, res, thumb, "image/webp");
            } catch (e) {
              if (e.code !== "ENOENT") throw e;
            }
            await atomicSave(
              thumb,
              await sharp(source)
                .resize(288, 162, { fit: "cover" })
                .webp({ quality: 77 })
                .toBuffer(),
            );
            return await file(req, res, thumb, "image/webp");
          }
          return await file(req, res, source, type);
        }
        if (area === "renders" && /^[a-f0-9]{64}\.(mp4|jpg)$/.test(key))
          return await file(
            req,
            res,
            join(jobs, key),
            key.endsWith(".mp4") ? "video/mp4" : "image/jpeg",
          );
        if (
          path === "/" ||
          /^\/assets\/[\w.-]+\.(js|css|woff2|webp)$/.test(path)
        ) {
          const target = path === "/" ? join(ui, "index.html") : join(ui, path);
          return await file(
            req,
            res,
            target,
            {
              ".html": "text/html",
              ".css": "text/css",
              ".js": "application/javascript",
              ".woff2": "font/woff2",
              ".webp": "image/webp",
            }[extname(target)],
          );
        }
      }
      throw httpError(404, "Unknown resource.");
    } catch (e) {
      if (res.headersSent) return res.destroy();
      reply(
        res,
        {
          error:
            e.issues?.[0]?.message ??
            (e.code === "ENOENT" ? "Resource is missing." : e.message),
        },
        e.status ?? (e.code === "ENOENT" ? 404 : 400),
      );
    }
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const root = resolve(
    process.env.SIMPLE_VIDEO_STUDIO_DIR ?? ".simple-video/studio",
  );
  const bindAddress = process.env.SIMPLE_VIDEO_HOST ?? "127.0.0.1";
  const publicAccess = process.env.SIMPLE_VIDEO_PUBLIC_URL
    ? { url: process.env.SIMPLE_VIDEO_PUBLIC_URL, token: randomUUID() }
    : undefined;
  const accessToken =
    !bindAddress.startsWith("127.") || publicAccess ? randomUUID() : undefined;
  const server = await createPlayground({
    root,
    bindAddress,
    accessToken,
    publicAccess,
    renderMode: process.env.SIMPLE_VIDEO_RENDER_MODE,
  });
  server.listen(Number(process.env.PORT ?? 4173), bindAddress, () => {
    const url = new URL(`http://${bindAddress}:${server.address().port}/`);
    if (accessToken) url.searchParams.set("access", accessToken);
    console.log("Simple Video at " + url.href);
    if (publicAccess) {
      const remote = new URL(publicAccess.url);
      remote.searchParams.set("access", publicAccess.token);
      console.log("Remote Simple Video at " + remote.href);
    }
  });
}
