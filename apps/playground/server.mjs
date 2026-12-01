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
  RENDER_VERSION,
  scoreWav,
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
  render = renderProject,
  narrate = generateNarration,
}) {
  if (!isIPv4(bindAddress) || bindAddress === "0.0.0.0")
    throw Error("Choose a specific local IPv4 address for the playground.");
  if (!bindAddress.startsWith("127.") && !accessToken)
    throw Error("A network playground requires an access link.");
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
    return { id, url, type };
  }
  async function startJob(project, profile) {
    const id = sha(JSON.stringify([RENDER_VERSION, project, profile]));
    if (active.has(id)) return active.get(id);
    try {
      const saved = JSON.parse(
        await readFile(join(jobs, id + ".json"), "utf8"),
      );
      if (saved.state === "ready") return saved;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const inputs = project.shots.map((s) => [s.assetId, "image/"]);
    for (const t of [project.music, project.voiceover])
      if (t) inputs.push([t.assetId, "audio/"]);
    const files = Object.create(null);
    for (const [key, prefix] of inputs) {
      if (!isId(key)) throw httpError(400, "Unknown asset.");
      const meta = await assetMeta(key);
      if (!meta.type.startsWith(prefix))
        throw httpError(400, "Asset type does not match the project.");
      files[key] = join(assets, key);
    }
    if (active.has(id)) return active.get(id);
    if (active.size >= 20)
      throw httpError(429, "Render queue is full. Try again shortly.");
    const job = { id, state: "queued" };
    active.set(id, job);
    queue = queue
      .then(async () => {
        try {
          job.state = "running";
          const result = await render(project, {
            root: join(root, "cache"),
            files,
            profile,
            progress: (shot, total) => {
              job.progress = `Shot ${shot} of ${total}`;
            },
          });
          try {
            await copyFile(result.output, join(jobs, id + ".mp4"));
            await copyFile(result.poster, join(jobs, id + ".jpg"));
          } finally {
            await result.dispose();
          }
          Object.assign(job, {
            state: "ready",
            url: "/renders/" + id + ".mp4",
            poster: "/renders/" + id + ".jpg",
            report: result.report,
            credits: result.credits,
          });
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
  let musicLibrary;
  async function loadMusicLibrary() {
    return Promise.all(
      ["playful", "suspense"].map(async (preset) => {
        const asset = await storeAsset(
          scoreWav({ music: preset, cues: [] }, 30),
          "audio/wav",
        );
        return {
          ...asset,
          name:
            preset === "playful"
              ? "Playful · Simple Video"
              : "Suspense · Simple Video",
        };
      }),
    );
  }
  return http.createServer(async (req, res) => {
    try {
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'",
      );
      const host = bindAddress + ":" + req.socket.localPort;
      if (req.headers.host !== host)
        throw httpError(403, "Open the address printed by Simple Video.");
      const url = new URL(req.url, "http://" + host),
        path = url.pathname;
      if (accessToken) {
        const cookie = "sv_access_" + req.socket.localPort + "=" + accessToken;
        if (
          req.method === "GET" &&
          path === "/" &&
          url.searchParams.get("access") === accessToken
        ) {
          res.writeHead(303, {
            location: "/",
            "set-cookie": cookie + "; HttpOnly; SameSite=Strict; Path=/",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          });
          return res.end();
        }
        if (!req.headers.cookie?.split(/;\s*/).includes(cookie))
          throw httpError(403, "Open the access link printed by Simple Video.");
      }
      if (req.method === "POST") {
        if (
          (req.headers.origin && req.headers.origin !== "http://" + host) ||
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
          return reply(res, await storeAsset(bytes, type));
        }
        if (path === "/api/narration") {
          const input = speechSchema.parse(await json(req));
          const key = sha(JSON.stringify([speechModel, input]));
          const receipt = join(assets, "speech-" + key + ".json");
          try {
            return reply(res, JSON.parse(await readFile(receipt, "utf8")));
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
          return reply(res, await take);
        }
        if (path === "/api/renders") {
          const data = await json(req);
          if (!["preview", "export"].includes(data.profile))
            throw httpError(400, "Unknown render profile.");
          return reply(
            res,
            await startJob(
              videoProjectSchema.parse(data.project),
              data.profile,
            ),
            202,
          );
        }
      } else if (req.method === "GET" || req.method === "HEAD") {
        const [, area, key] = path.split("/");
        if (path === "/api/music") {
          musicLibrary ??= loadMusicLibrary().catch((e) => {
            musicLibrary = undefined;
            throw e;
          });
          return reply(res, await musicLibrary);
        }
        if (area === "api" && key === "renders") {
          const id = path.split("/")[3];
          if (isId(id))
            return reply(
              res,
              active.get(id) ??
                JSON.parse(await readFile(join(jobs, id + ".json"), "utf8")),
            );
        }
        if (area === "media" && isId(key))
          return await file(
            req,
            res,
            join(assets, key),
            (await assetMeta(key)).type,
          );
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
  const accessToken = bindAddress.startsWith("127.") ? undefined : randomUUID();
  const server = await createPlayground({ root, bindAddress, accessToken });
  server.listen(Number(process.env.PORT ?? 4173), bindAddress, () => {
    const url = new URL(`http://${bindAddress}:${server.address().port}/`);
    if (accessToken) url.searchParams.set("access", accessToken);
    console.log("Simple Video at " + url.href);
  });
}
