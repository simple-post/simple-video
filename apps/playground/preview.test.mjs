import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { createShot } from "@simple-post/video-core";
import { createPlayground } from "./server.mjs";

async function openStudio(t, options, backend = {}) {
  const root = await mkdtemp(join(tmpdir(), "video-preview-"));
  const server = await createPlayground({ root, ...backend });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await rm(root, { force: true, recursive: true, maxRetries: 5 });
  });
  const url = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    channel: "chrome",
    // Hosted Linux runners exercise the real shader through a software GPU.
    args:
      process.platform === "linux"
        ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
        : [],
  });
  const page = await browser.newPage(options);
  return { page, url, root, server };
}

async function showSettings(page, title) {
  const view = page
    .getByRole("group", { name: "Editing panels" })
    .getByRole("button", { name: "Settings" });
  if (
    (await view.isVisible()) &&
    (await view.getAttribute("aria-pressed")) !== "true"
  )
    await view.click();
  const panel = page
    .getByRole("complementary", { name: "Video settings" })
    .getByRole("button", { name: title, exact: true });
  if ((await panel.getAttribute("aria-expanded")) !== "true")
    await panel.click();
}

// These tests exercise the rendered-preview fallback on devices without WebGL.
async function disableWebGL(page) {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === "webgl2" ? null : original.call(this, type, ...args);
    };
  });
}
async function seedDraft(page, draft) {
  await page.addInitScript((initial) => {
    const key = "simple-video.studio.v1";
    if (localStorage.getItem(key) === null)
      localStorage.setItem(key, JSON.stringify(initial));
  }, draft);
}

test(
  "settings keep the displayed preview until the replacement frame is ready",
  { timeout: 60000 },
  async (t) => {
    const { page, url } = await openStudio(t);
    await disableWebGL(page);
    const shots = [],
      assets = {};
    for (const [index, background] of ["#245575", "#975131"].entries()) {
      const body = await sharp({
        create: { width: 400, height: 160, channels: 3, background },
      })
        .png()
        .toBuffer();
      const response = await fetch(url + "/api/assets", {
        method: "POST",
        headers: { "content-type": "image/png", "X-Simple-Video": "1" },
        body,
      });
      assert.ok(response.ok);
      const asset = await response.json();
      assets[asset.id] = asset;
      shots.push({
        ...createShot("shot" + index, asset.id),
        direction: "still",
        frames: 120,
      });
    }
    await seedDraft(page, {
      project: { schemaVersion: 1, name: "Wide photos", shots },
      assets,
    });

    await page.goto(url);
    const player = page.locator(".sv-frame video[controls]");
    const photo = page.locator(".sv-frame img");
    const ready = page.getByText("Ready to play", { exact: true });
    await ready.waitFor();
    await player.evaluate(async (video) => {
      const seeked = new Promise((resolve) =>
        video.addEventListener("seeked", resolve, { once: true }),
      );
      video.currentTime = 1.5;
      await seeked;
    });
    const original = await player.elementHandle();
    const originalFrame = await player.boundingBox();
    assert.ok(
      originalFrame &&
        originalFrame.height > 100 &&
        Math.abs(originalFrame.width / originalFrame.height - 9 / 16) < 0.01,
    );
    const originalSrc = await player.getAttribute("src");
    const render = Promise.withResolvers(),
      media = Promise.withResolvers(),
      mediaRequested = Promise.withResolvers();
    await page.route("**/api/renders", async (route) => {
      await render.promise;
      await route.continue();
    });
    await page.route("**/renders/*.mp4", async (route) => {
      if (new URL(route.request().url()).pathname !== originalSrc) {
        mediaRequested.resolve();
        await media.promise;
      }
      await route.continue();
    });
    // Release pending routes even if an assertion fails.
    t.after(() => {
      render.resolve();
      media.resolve();
    });
    await showSettings(page, "Framing & timing");
    await page
      .getByRole("combobox", { name: /^Framing/ })
      .selectOption("contain");
    await page.getByText("Updating preview…").waitFor();
    async function assertOriginalFrame() {
      assert.equal(await photo.count(), 0);
      assert.ok(await player.evaluate((el, old) => el === old, original));
      assert.deepEqual(await player.boundingBox(), originalFrame);
      assert.equal(await player.evaluate((el) => el.currentTime), 1.5);
    }
    await assertOriginalFrame();
    render.resolve();
    await mediaRequested.promise;
    await assertOriginalFrame();
    media.resolve();
    await ready.waitFor();
    assert.notEqual(await player.getAttribute("src"), originalSrc);
    assert.ok(
      Math.abs((await player.evaluate((el) => el.currentTime)) - 1.5) < 1 / 30,
    );
    await showSettings(page, "Framing & timing");
    const duration = page.getByLabel("Duration (seconds)");
    assert.deepEqual(
      await duration.evaluate((field) => {
        const row = field.closest("label");
        const caption = document.createRange();
        caption.selectNodeContents(row.firstChild);
        const labelBox = caption.getBoundingClientRect();
        const fieldBox = field.getBoundingClientRect();
        const difference = Math.abs(
          labelBox.top +
            labelBox.height / 2 -
            fieldBox.top -
            fieldBox.height / 2,
        );
        return {
          display: getComputedStyle(row).display,
          centered: difference <= 2,
        };
      }),
      { display: "flex", centered: true },
    );
    await duration.fill("1");
    await duration.press("Enter");
    await ready.waitFor();
    const shortened = await player.evaluate((el) => [
      el.duration,
      el.currentTime,
      el.paused,
    ]);
    assert.equal(shortened[0], 1);
    assert.ok(shortened[1] > 0.9 && shortened[1] < 1);
    assert.equal(shortened[2], true);

    await page.getByRole("button", { name: "Full cut", exact: true }).click();
    await ready.waitFor();
    // Slow playback leaves time for a full native rerender on a busy CI runner.
    await player.evaluate(async (el) => {
      el.muted = true;
      el.playbackRate = 0.25;
      await el.play();
    });
    await showSettings(page, "Text overlay");
    await page.getByPlaceholder("Add a caption").fill("Revised");
    assert.equal(
      await page
        .getByRole("button", { name: "Full cut", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    await ready.waitFor();
    const playback = await player.evaluate((el) => ({
      paused: el.paused,
      time: el.currentTime,
      rate: el.playbackRate,
      muted: el.muted,
    }));
    assert.equal(playback.paused, false);
    assert.ok(playback.time > 0);
    assert.equal(playback.rate, 0.25);
    assert.equal(playback.muted, true);

    const fullCut = await player.getAttribute("src");
    await page.route(
      "**/api/renders",
      (route) =>
        route.fulfill({
          json: { state: "failed", error: "Test render failure" },
        }),
      { times: 1 },
    );
    await showSettings(page, "Text overlay");
    await page.getByPlaceholder("Add a caption").fill("Final");
    await page.getByRole("button", { name: "Retry preview" }).waitFor();
    assert.equal(await player.getAttribute("src"), fullCut);
    assert.equal(await photo.count(), 0);
    await page.getByRole("button", { name: "Retry preview" }).click();
    await ready.waitFor();
    await page
      .getByRole("button", { name: "Select shot 2", exact: true })
      .click();
    await photo.waitFor();
    assert.equal(await photo.getAttribute("src"), assets[shots[1].assetId].url);
    assert.equal(
      await photo.evaluate((el) => getComputedStyle(el).objectFit),
      "cover",
    );
    await ready.waitFor();
    assert.equal(await player.evaluate((el) => el.currentTime), 0);
  },
);

test(
  "dragging a fill crop persists per shot and matches the exported frame",
  { timeout: 60000 },
  async (t) => {
    const { page, url, root } = await openStudio(t);
    await disableWebGL(page);
    const bytes = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="200" height="200" fill="red"/><rect x="200" width="200" height="200" fill="lime"/><rect x="400" width="200" height="200" fill="blue"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    const response = await fetch(url + "/api/assets", {
      method: "POST",
      headers: { "content-type": "image/png", "X-Simple-Video": "1" },
      body: bytes,
    });
    const a = await response.json();
    const shots = ["first", "second"].map((id) => ({
      ...createShot(id, a.id),
      direction: "still",
      frames: 15,
    }));
    assert.ok(response.ok);
    await seedDraft(page, {
      project: { schemaVersion: 1, name: "Colors", shots },
      assets: { [a.id]: a },
    });
    await page.goto(url);
    const ratio = page.getByLabel("Aspect ratio");
    assert.equal(await ratio.inputValue(), "9:16");
    await ratio.selectOption("1:1");
    await page.getByRole("button", { name: "Full cut", exact: true }).click();
    await page
      .getByRole("region", { name: "Framing & timing" })
      .getByRole("button", { name: "Adjust crop" })
      .click();
    assert.equal(
      await page
        .getByRole("button", { name: "Shot", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    const crop = page.getByRole("group", { name: "Reposition photo" });
    await crop.locator("img").evaluate((img) => img.decode());
    const frame = await crop.boundingBox();
    assert.ok(frame.width > 100 && Math.abs(frame.width - frame.height) < 1);
    // Drag the image left until the right edge of the source fills the square.
    for (let i = 0; i < 2; i++) {
      await page.mouse.move(
        frame.x + frame.width * 0.9,
        frame.y + frame.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        frame.x + frame.width * 0.1,
        frame.y + frame.height / 2,
        { steps: 4 },
      );
      await page.mouse.up();
    }
    const position = () =>
      crop.locator("img").evaluate((img) => img.style.objectPosition);
    assert.equal(await position(), "100% 50%");
    await crop.press("ArrowRight");
    assert.equal(await position(), "98% 50%");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.equal(await position(), "100% 50%");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    const ready = page.getByText("Ready to play", { exact: true });
    await ready.waitFor();
    const player = page.locator(".sv-frame video[controls]");
    const sample = (video) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      context.drawImage(
        video,
        video.videoWidth / 2,
        video.videoHeight / 2,
        1,
        1,
        0,
        0,
        1,
        1,
      );
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    assert.ok((await player.evaluate(sample))[2] > 220);
    const previewSize = () =>
      player.evaluate((v) => [v.videoWidth, v.videoHeight]);
    assert.deepEqual(await previewSize(), [360, 360]);
    await page.reload();
    await ready.waitFor();
    assert.equal(await ratio.inputValue(), "1:1");
    assert.ok((await player.evaluate(sample))[2] > 220);
    await page
      .getByRole("button", { name: "Select shot 2", exact: true })
      .click();
    await ready.waitFor();
    assert.ok((await player.evaluate(sample))[1] > 220);
    await page.getByRole("button", { name: "Export MP4", exact: true }).click();
    const link = page.getByRole("link", { name: "Download MP4" });
    await link.waitFor();
    const mp4 = await link.getAttribute("href");
    const file = join(root, "export-check.mp4");
    const downloaded = await fetch(new URL(mp4, url));
    assert.ok(downloaded.ok);
    await writeFile(file, Buffer.from(await downloaded.arrayBuffer()));
    const metadata = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height,nb_frames",
          "-of",
          "json",
          file,
        ],
        { encoding: "utf8" },
      ),
    ).streams[0];
    assert.deepEqual(metadata, { width: 1080, height: 1080, nb_frames: "30" });
    for (const [time, channel] of [
      ["0", 2],
      ["0.7", 1],
    ]) {
      const rgb = execFileSync("ffmpeg", [
        "-loglevel",
        "error",
        "-ss",
        time,
        "-i",
        file,
        "-vf",
        "crop=4:4,scale=1:1",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ]);
      assert.ok(rgb[channel] > 220, `sample at ${time}s: ${Array.from(rgb)}`);
    }

    await page.setViewportSize({ width: 390, height: 820 });
    await showSettings(page, "Framing & timing");
    await ratio.selectOption("16:9");
    await page.getByRole("button", { name: "Full cut", exact: true }).click();
    await ready.waitFor();
    assert.deepEqual(await previewSize(), [640, 360]);
    const wide = await player.boundingBox();
    assert.ok(
      wide.width < 390 && Math.abs(wide.width / wide.height - 16 / 9) < 0.01,
    );
    await showSettings(page, "Framing & timing");
    await page
      .getByRole("combobox", { name: /^Framing/ })
      .selectOption("contain");
    assert.equal(
      await page.getByRole("button", { name: "Adjust crop" }).count(),
      0,
    );
  },
);

test(
  "camera controls combine effects and report the active server stage",
  { timeout: 30000 },
  async (t) => {
    const { page, url } = await openStudio(t);
    await disableWebGL(page);
    const bytes = await sharp({
      create: { width: 160, height: 80, channels: 3, background: "#337799" },
    })
      .png()
      .toBuffer();
    const asset = await (
      await fetch(url + "/api/assets", {
        method: "POST",
        headers: { "X-Simple-Video": "1", "Content-Type": "image/png" },
        body: bytes,
      })
    ).json();
    const initial = { ...createShot("one", asset.id), direction: "still" };
    await seedDraft(page, {
      project: {
        schemaVersion: 1,
        name: "Motion",
        shots: [initial, { ...initial, id: "two" }],
      },
      assets: { [asset.id]: asset },
    });
    let activeStage = "Estimating the photo’s depth map";
    await page.route("**/api/renders", (route) =>
      route.fulfill({
        json: { state: "running", id: "test", progress: activeStage },
      }),
    );
    await page.route("**/api/renders/test", (route) =>
      route.fulfill({
        json: { state: "running", id: "test", progress: activeStage },
      }),
    );
    await page.goto(url);
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("left");
    await page
      .getByRole("combobox", { name: "Zoom", exact: true })
      .selectOption("out");
    await page
      .getByRole("combobox", { name: "Pan", exact: true })
      .selectOption("down");
    const amount = page.getByRole("slider", { name: /Zoom amount/ });
    await amount.focus();
    await amount.press("ArrowRight");
    await page
      .getByRole("button", { name: "Apply timing and motion to all" })
      .click();
    await page.getByRole("button", { name: "Select shot 2" }).click();
    await page.getByText(activeStage, { exact: true }).waitFor();
    activeStage = "Rendering parallax frames from the depth map";
    await page.getByText(activeStage, { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel("Parallax direction").inputValue(),
      "left",
    );
    assert.equal(await amount.inputValue(), "16");
    assert.equal(
      await page
        .getByRole("combobox", { name: "Pan", exact: true })
        .inputValue(),
      "down",
    );
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("still");
    await page
      .getByRole("combobox", { name: "Zoom", exact: true })
      .selectOption("off");
    await page.reload();
    await page.getByRole("button", { name: "Select shot 2" }).click();
    await showSettings(page, "Camera motion");
    assert.equal(
      await page
        .getByRole("combobox", { name: "Zoom", exact: true })
        .inputValue(),
      "off",
    );
    assert.equal(
      await page
        .getByRole("combobox", { name: "Pan", exact: true })
        .inputValue(),
      "down",
    );
  },
);

test(
  "phone editing supports touch crop, storyboard ordering, audio and MP4 export",
  { timeout: 90000 },
  async (t) => {
    const { page, url } = await openStudio(t, {
      viewport: { width: 390, height: 700 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });
    await page.goto(url);
    const bytes = await sharp({
      create: { width: 500, height: 180, channels: 3, background: "#224662" },
    })
      .jpeg()
      .toBuffer();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose photos" }).tap();
    await (
      await chooser
    ).setFiles([
      { name: "one.jpg", mimeType: "image/jpeg", buffer: bytes },
      { name: "two.jpg", mimeType: "image/jpeg", buffer: bytes },
    ]);
    const tools = page.getByRole("group", { name: "Editing panels" });
    await tools.getByRole("button", { name: "Settings" }).tap();
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("still");
    assert.equal(
      await page.getByRole("button", { name: "1s", exact: true }).count(),
      0,
    );
    await showSettings(page, "Framing & timing");
    const duration = page.getByLabel("Duration (seconds)");
    await duration.fill("1");
    await duration.press("Enter");
    await showSettings(page, "Camera motion");
    await page.getByRole("button", { name: "About parallax depth maps" }).tap();
    await page
      .getByRole("tooltip")
      .filter({ hasText: "The first parallax render saves a depth map" })
      .waitFor();
    await showSettings(page, "Text overlay");
    await page.getByPlaceholder("Add a caption").fill("Take a closer look");
    await page.getByLabel("Text style").selectOption("card");
    assert.equal(
      await page
        .getByRole("button", { name: "Camera motion" })
        .getAttribute("aria-expanded"),
      "false",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Text overlay" })
        .getAttribute("aria-expanded"),
      "true",
    );
    await showSettings(page, "Camera motion");
    await page
      .getByRole("combobox", { name: "Zoom", exact: true })
      .selectOption("out");
    await page
      .getByRole("button", { name: "Apply timing and motion to all" })
      .tap();
    await tools.getByRole("button", { name: "Storyboard" }).tap();
    await page.getByRole("button", { name: "Move later" }).tap();
    assert.equal(
      await page
        .getByRole("button", { name: "Select shot 2" })
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.match(
      await page.locator(".sv-timeline img").first().getAttribute("src"),
      /thumbnail=1$/,
    );
    await showSettings(page, "Framing & timing");
    await page
      .getByRole("region", { name: "Framing & timing" })
      .getByRole("button", { name: "Adjust crop" })
      .tap();
    const crop = page.getByRole("group", { name: "Reposition photo" });
    await crop.locator("img").evaluate((img) => img.decode());
    const r = await crop.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = async (type, x) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: r.y + r.height / 2 }],
      });
    await touch("touchStart", r.x + r.width * 0.8);
    await touch("touchMove", r.x + r.width * 0.2);
    await touch("touchEnd");
    assert.ok(
      await crop
        .locator("img")
        .evaluate((img) => parseFloat(img.style.objectPosition) > 50),
    );
    await page.getByRole("button", { name: "Done", exact: true }).tap();
    await showSettings(page, "Music");
    await page.getByLabel("Music library").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Full cut", exact: true }).tap();
    await page.getByText("Ready to play", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Export MP4", exact: true }).tap();
    const download = page.getByRole("link", { name: "Download MP4" });
    await download.waitFor();
    const exported = await page.request.get(
      new URL(await download.getAttribute("href"), url).href,
      { headers: { Range: "bytes=0-31" } },
    );
    assert.equal(exported.status(), 206);
    for (const [width, height] of [
      [320, 568],
      [844, 390],
      [390, 700],
    ]) {
      await page.setViewportSize({ width, height });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await page.getByLabel("Playground theme").selectOption("simple-photo");
    await tools.getByRole("button", { name: "Storyboard" }).tap();
    assert.ok(
      await page
        .getByRole("button", { name: "Add photos", exact: true })
        .isVisible(),
    );
    const storyboard = page.getByRole("region", { name: "Storyboard" });
    await storyboard.getByRole("button", { name: "Remove photo" }).tap();
    assert.equal(
      await storyboard.getByRole("button", { name: /Select shot/ }).count(),
      1,
    );
    await storyboard.getByRole("button", { name: "Clear project" }).tap();
    await page.getByRole("button", { name: "Choose photos" }).waitFor();
    await page.getByRole("button", { name: "Undo", exact: true }).tap();
    assert.equal(
      await storyboard.getByRole("button", { name: /Select shot/ }).count(),
      1,
    );
  },
);

test("large phone JPEGs upload at render size and one unreadable file preserves the other shots", async (t) => {
  const { page, url, server } = await openStudio(t, {
    viewport: { width: 390, height: 700 },
    isMobile: true,
    hasTouch: true,
  });
  await disableWebGL(page);
  const { randomBytes } = await import("node:crypto");
  const width = 3600,
    height = 1600;
  const jpeg = await sharp(randomBytes(width * height * 3), {
    raw: { width, height, channels: 3 },
  })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 98 })
    .toBuffer();
  await page.route("**/api/renders", (r) =>
    r.fulfill({
      json: { state: "running", id: "photo", progress: "Checking photo" },
    }),
  );
  await page.route("**/api/renders/photo", (r) =>
    r.fulfill({
      json: { state: "running", id: "photo", progress: "Checking photo" },
    }),
  );
  await page.goto(url);
  let uploadBytes = 0;
  server.prependListener("request", (req) => {
    if (
      req.url === "/api/assets" &&
      req.headers["content-type"] === "image/jpeg"
    )
      uploadBytes = Number(req.headers["content-length"]);
  });
  const sent = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/assets") &&
      req.headers()["content-type"] === "image/jpeg",
  );
  await page.getByLabel("Upload photos").setInputFiles([
    {
      name: "corrupt.png",
      mimeType: "image/png",
      buffer: Buffer.from("broken"),
    },
    { name: "oriented.jpg", mimeType: "image/jpeg", buffer: jpeg },
  ]);
  const request = await sent;
  const asset = await (await request.response()).json();
  assert.ok(
    uploadBytes > 0 && uploadBytes < jpeg.length * 0.6,
    `Sent ${uploadBytes} of ${jpeg.length} bytes`,
  );
  const normalized = await sharp(
    Buffer.from(await (await fetch(url + asset.url)).arrayBuffer()),
  ).metadata();
  assert.deepEqual([normalized.width, normalized.height], [1138, 2560]);
  await page.getByRole("button", { name: "Select shot 1" }).waitFor();
  assert.match(await page.getByRole("alert").textContent(), /corrupt\.png/);
});

test(
  "live shot uses one depth map for edits, touch playback and scrubbing, then renders the full cut",
  { timeout: 60000 },
  async (t) => {
    let estimates = 0;
    const depth = await sharp(
      Buffer.from(
        '<svg width="320" height="240"><rect width="320" height="240" fill="black"/><rect x="70" y="40" width="100" height="160" fill="white"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    const gate = Promise.withResolvers();
    t.after(() => gate.resolve());
    const { page, url } = await openStudio(
      t,
      {
        viewport: { width: 390, height: 820 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
      {
        prepareDepth: async (_photo, _cache, stage) => {
          estimates++;
          stage("Estimating the photo’s depth map");
          await gate.promise;
          return depth;
        },
      },
    );
    const image = await sharp(
      Buffer.from(
        '<svg width="320" height="240"><rect width="320" height="240" fill="#227799"/><rect x="70" y="40" width="100" height="160" fill="#fcb501"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    let preparations = 0,
      renders = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/depth"))
        preparations++;
      if (r.method() === "POST" && r.url().endsWith("/api/renders")) renders++;
    });
    await page.goto(url);
    await page.getByLabel("Upload photos").setInputFiles({
      name: "relief.png",
      mimeType: "image/png",
      buffer: image,
    });
    await page
      .getByText("Estimating the photo’s depth map", { exact: true })
      .waitFor();
    gate.resolve();
    const ready = page.getByText("Live preview", { exact: true });
    await ready.waitFor();
    const canvas = page.getByRole("img", { name: "Live shot preview" });
    const handle = await canvas.elementHandle();
    assert.ok(await canvas.evaluate((c) => c.width > c.clientWidth));
    const tools = page.getByRole("group", { name: "Editing panels" });
    await tools.getByRole("button", { name: "Settings" }).tap();
    const scrub = page.getByRole("slider", { name: "Shot playhead" });
    await scrub.fill("54");
    const before = await canvas.screenshot();
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("left");
    assert.notDeepEqual(await canvas.screenshot(), before);
    await page
      .getByRole("combobox", { name: "Zoom", exact: true })
      .selectOption("out");
    await page
      .getByRole("combobox", { name: "Pan", exact: true })
      .selectOption("up");
    await showSettings(page, "Text overlay");
    await page.getByPlaceholder("Add a caption").fill("Live caption");
    await page.locator(".sv-live-caption").getByText("Live caption").waitFor();
    await showSettings(page, "Framing & timing");
    await page
      .getByRole("combobox", { name: /^Framing/ })
      .selectOption("contain");
    await page.getByLabel("Aspect ratio").selectOption("16:9");
    assert.ok(await canvas.evaluate((el, old) => el === old, handle));
    assert.equal(await scrub.inputValue(), "54");
    assert.equal(
      await page.getByRole("button", { name: "1s", exact: true }).count(),
      0,
    );
    await showSettings(page, "Framing & timing");
    const duration = page.getByLabel("Duration (seconds)");
    await duration.fill("1");
    await duration.press("Enter");
    await showSettings(page, "Camera motion");
    await page.getByRole("button", { name: "About parallax depth maps" }).tap();
    await page
      .getByRole("tooltip")
      .getByText("The first parallax render saves a depth map", {
        exact: false,
      })
      .waitFor();
    await showSettings(page, "Text overlay");
    await page.getByPlaceholder("Add a caption").fill("Take a closer look");
    await page.getByLabel("Text style").selectOption("card");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Shot playhead"]').value === "29",
    );
    await page.getByRole("button", { name: "Play preview" }).tap();
    await page.waitForFunction(
      () =>
        Number(document.querySelector('[aria-label="Shot playhead"]').value) <
        29,
    );
    await page.getByRole("button", { name: "Pause preview" }).tap();
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("still");
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("diagonal-back");
    await ready.waitFor();
    assert.equal(estimates, 1);
    assert.equal(preparations, 1);
    assert.equal(renders, 0);
    // A full-cut preview uses the native player, even for one silent shot.
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax direction").selectOption("still");
    await page.getByRole("button", { name: "Full cut", exact: true }).tap();
    await page.getByText("Ready to play", { exact: true }).waitFor();
    assert.equal(renders, 1);
    await page.getByRole("button", { name: "Shot", exact: true }).tap();
    await ready.waitFor();
    await canvas.evaluate((el) =>
      el.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(),
    );
    await page.getByText("Rendered preview · Graphics context lost").waitFor();
    await page.getByText("Ready to play", { exact: true }).waitFor();
  },
);

test("storyboard removal targets one occurrence and clear resets the draft with undo", async (t) => {
  const { page, url } = await openStudio(t);
  const bytes = await sharp({
    create: { width: 64, height: 32, channels: 3, background: "#37485e" },
  })
    .png()
    .toBuffer();
  const photo = await (
    await fetch(url + "/api/assets", {
      method: "POST",
      headers: { "content-type": "image/png", "x-simple-video": "1" },
      body: bytes,
    })
  ).json();
  const [music, voiceover] = await (await fetch(url + "/api/music")).json();
  const project = {
    schemaVersion: 1,
    name: "My edit",
    aspectRatio: "1:1",
    shots: ["one", "two", "three"].map((id) => ({
      ...createShot(id, photo.id),
      direction: "still",
      caption: id,
    })),
    music: { assetId: music.id, startSeconds: 0, gainDb: -12 },
    voiceover: { assetId: voiceover.id, startSeconds: 1, gainDb: -2 },
  };
  await seedDraft(page, {
    project,
    assets: Object.fromEntries([photo, music, voiceover].map((a) => [a.id, a])),
  });
  await page.goto(url);
  const board = page.getByRole("region", { name: "Storyboard" });
  const remove = board.getByRole("button", { name: "Remove photo" });
  const clear = board.getByRole("button", { name: "Clear project" });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const readProject = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem("simple-video.studio.v1")).project,
    );
  await board.getByRole("button", { name: "Select shot 2" }).click();
  await remove.click();
  assert.deepEqual(
    (await readProject()).shots.map((s) => s.id),
    ["one", "three"],
  );
  assert.equal(
    await page.getByPlaceholder("Add a caption").inputValue(),
    "three",
  );
  await undo.click();
  assert.deepEqual(await readProject(), project);
  assert.equal(
    await page.getByPlaceholder("Add a caption").inputValue(),
    "two",
  );
  await showSettings(page, "Voiceover");
  await page.getByText("Generate AI voiceover", { exact: true }).click();
  const narration = page
    .locator("details")
    .filter({ has: page.getByText("Generate AI voiceover", { exact: true }) });
  const script = narration.locator("textarea");
  const voice = narration.locator("select");
  await script.fill("Narration draft");
  await voice.selectOption("cedar");
  await clear.click();
  await page.getByRole("button", { name: "Choose photos" }).waitFor();
  assert.deepEqual(await readProject(), {
    schemaVersion: 1,
    name: "Untitled cut",
    shots: [],
  });
  assert.equal(await page.getByLabel("Aspect ratio").inputValue(), "9:16");
  assert.equal(await script.inputValue(), "");
  assert.ok(
    await page.getByRole("button", { name: "Export MP4" }).isDisabled(),
  );
  await undo.click();
  assert.deepEqual(await readProject(), project);
  assert.equal(await script.inputValue(), "Narration draft");
  assert.equal(await voice.inputValue(), "cedar");
  await remove.click();
  await remove.click();
  await remove.click();
  assert.equal((await readProject()).shots.length, 0);
  assert.deepEqual((await readProject()).music, project.music);
  await clear.click();
  await page.reload();
  await page.getByRole("button", { name: "Choose photos" }).waitFor();
  assert.equal((await readProject()).name, "Untitled cut");
  assert.ok((await fetch(new URL(photo.url, url))).ok);
});

test(
  "browser-only mode exports a playable MP4 with parallax, caption and AAC",
  { timeout: 90000 },
  async (t) => {
    const photo = await sharp({
      create: { width: 540, height: 960, channels: 3, background: "#3380a0" },
    })
      .png()
      .toBuffer();
    const depth = await sharp({
      create: { width: 54, height: 96, channels: 3, background: "#bbbbbb" },
    })
      .png()
      .toBuffer();
    let depthCalls = 0;
    let layerCalls = 0;
    let renders = 0;
    const { page, url, root } = await openStudio(
      t,
      { acceptDownloads: true },
      {
        renderMode: "browser",
        prepareDepth: async (_photo, _root, _stage, lama) => {
          if (lama) {
            layerCalls++;
            return sharp({
              create: {
                width: 108,
                height: 96,
                channels: 3,
                background: "#ff00ff",
              },
            })
              .png()
              .toBuffer();
          }
          depthCalls++;
          return depth;
        },
        render: async () => {
          throw Error("The browser-only server accepted a render.");
        },
      },
    );
    const headers = {
      "X-Simple-Video": "1",
      "content-type": "application/json",
    };
    const upload = await fetch(url + "/api/assets", {
      method: "POST",
      headers: { ...headers, "content-type": "image/png" },
      body: photo,
    });
    assert.ok(upload.ok);
    const asset = await upload.json();
    const [music] = await (await fetch(url + "/api/music")).json();
    const project = {
      schemaVersion: 1,
      name: "Browser export",
      shots: [
        {
          ...createShot("test", asset.id),
          frames: 15,
          caption: "Browser caption",
        },
      ],
      music: { assetId: music.id, gainDb: -6, startSeconds: 0 },
    };
    await seedDraft(page, {
      project,
      assets: { [asset.id]: asset, [music.id]: music },
    });
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/renders"))
        renders++;
    });
    await page.goto(url + "/?render=backend");
    await page.getByText("Live preview", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Render engine").count(), 0);
    await showSettings(page, "Camera motion");
    await page.getByLabel("Parallax rendering").selectOption("lama");
    await page.getByText("Live preview", { exact: true }).waitFor();
    assert.equal(layerCalls, 1);
    assert.equal(
      (
        await fetch(url + "/api/renders", {
          method: "POST",
          headers,
          body: JSON.stringify({ project, profile: "export" }),
        })
      ).status,
      403,
    );
    const canEncode = await page.evaluate(async () => {
      if (!window.VideoEncoder) return false;
      return (
        await VideoEncoder.isConfigSupported({
          codec: "avc1.420028",
          width: 1080,
          height: 1920,
          bitrate: 8000000,
          framerate: 30,
        })
      ).supported;
    });
    if (!canEncode) {
      await page.getByRole("button", { name: "Export MP4" }).click();
      await page
        .getByRole("alert")
        .getByText(/H\.264 encoding is unavailable/)
        .waitFor();
      assert.equal(renders, 0);
      return;
    }
    await page.getByRole("button", { name: "Full cut" }).click();
    await page
      .getByText("Ready to play", { exact: true })
      .waitFor({ timeout: 40000 });
    assert.match(
      await page
        .locator('video[aria-label="Video preview"]')
        .getAttribute("src"),
      /^blob:/,
    );
    await page.getByRole("button", { name: "Export MP4" }).click();
    const link = page.getByRole("link", { name: "Download MP4" });
    await link.waitFor({ timeout: 40000 });
    assert.match(await link.getAttribute("href"), /^blob:/);
    const download = page.waitForEvent("download");
    await link.click();
    const file = join(root, "browser-test.mp4");
    await (await download).saveAs(file);
    const { streams } = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-of", "json", file],
        { encoding: "utf8" },
      ),
    );
    const [video, audio] = streams;
    assert.deepEqual(
      [video.codec_name, video.width, video.height, video.nb_frames],
      ["h264", 1080, 1920, "15"],
    );
    assert.equal(audio.codec_name, "aac");
    const frame = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      "crop=240:30:420:1610,format=gray",
      "-f",
      "rawvideo",
      "-",
    ]);
    assert.ok(
      frame.some((value) => value > 205),
      "caption text is visible inside the MP4",
    );
    assert.equal(depthCalls, 1);
    assert.equal(layerCalls, 1);
    assert.equal(renders, 0);
  },
);
