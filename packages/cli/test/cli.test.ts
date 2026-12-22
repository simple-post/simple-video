import { depthflowMotion } from "../src/runtime.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  access,
  chmod,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SpecSchema, template, planExperiment } from "../src/spec.js";
import { initProject, readRecipe } from "../src/project.js";
import { LocalImages } from "../src/provider.js";
import { uvArtifact, setup, runtimePaths } from "../src/runtime.js";
import { CliError, cliCommand, hash } from "../src/io.js";

const exec = promisify(execFile);
const bin = fileURLToPath(new URL("../../bin/run.js", import.meta.url));
async function cli(args: string[], cwd?: string) {
  const { stdout, stderr } = await exec(process.execPath, [bin, ...args], {
    cwd,
    env: {
      ...process.env,
      OPENAI_API_KEY: "",
      SIMPLE_VIDEO_CONFIG_DIR: join(
        tmpdir(),
        `simple-video-empty-config-${process.pid}`,
      ),
    },
    timeout: 60_000,
  });
  return { ...JSON.parse(stdout), stderr };
}
test("the default recipe chooses the approved subtle DepthFlow settings", () => {
  const s = template("story");
  assert.equal(s.video.parallaxEngine, "depthflow");
  assert.equal(s.video.parallaxIntensity, 0.105);
  assert.equal(s.video.audio, "silent");
  assert.ok(!planExperiment(s).caption.includes("paleoflux"));
  const b = template("battle");
  assert.equal(b.video.parallaxIntensity, 0.15);
  assert.equal(planExperiment(b).scenes[0]?.layout, "split");
});
test("project recipes resolve local photos relative to the recipe, independent of cwd", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-project-"));
  try {
    const initialized = await initProject(
      join(dir, "project with spaces"),
      "story",
      true,
    );
    const spec = await readRecipe(initialized.recipe),
      ids = planExperiment(spec).assets.map((a) => a.id);
    const local = await LocalImages.fromSpec(spec, ids);
    assert.equal(local.paid, false);
    const bytes = (await local.generate(planExperiment(spec).assets[0]!)).bytes;
    assert.equal(
      hash(bytes),
      hash(await readFile(spec.image.files![ids[0]!]!)),
    );
    const planned = await cli(
      ["--project", initialized.directory, "plan", "--json", "--no-input"],
      tmpdir(),
    );
    assert.equal(planned.data.paidImageRequests, 0);
    assert.equal(planned.data.assetIds.length, 3);
    await assert.rejects(
      initProject(initialized.directory, "story", true),
      /already contains/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("paid generation is a plan until --execute, with no key or runtime required", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-paid-plan-"));
  try {
    await initProject(dir, "story");
    const x = await cli(["--project", dir, "create", "--id", "demo", "--json"]);
    assert.equal(x.ok, true);
    assert.equal(x.data.executed, false);
    assert.equal(x.data.paidImageRequests, 3);
    await assert.rejects(
      cli(["--project", dir, "create", "--id", "demo", "--execute"]),
      (e: unknown) => {
        const error = e as { code: number; stderr: string };
        assert.equal(error.code, 3);
        assert.equal(JSON.parse(error.stderr).error.code, "SETUP_REQUIRED");
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("init stores explicit prompts, previews them in plans, and rejects missing content without creating files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-content-"));
  try {
    const single = join(dir, "single"),
      prompt =
        "A T. rex trying to eat spaghetti in a tiny Italian restaurant, realistic layered photo";
    await cli([
      "init",
      single,
      "--prompt",
      prompt,
      "--duration",
      "4",
      "--name",
      "Tiny arms",
    ]);
    const spec = await readRecipe(join(single, "simple-video.json"));
    assert.equal(spec.type, "loop");
    if (spec.type !== "loop") throw Error("Expected single image");
    assert.equal(spec.prompt, prompt);
    assert.equal(spec.duration, 4);
    assert.equal(spec.caption, "");
    const planned = await cli(["--project", single, "plan"]);
    assert.equal(planned.data.descriptions[0].prompt, prompt);
    assert.ok(planned.data.assets[0].prompt.includes(prompt));
    const notExecuted = await cli([
      "--project",
      single,
      "create",
      "--id",
      "first",
    ]);
    assert.equal(notExecuted.data.executed, false);
    assert.equal(notExecuted.data.paidImageRequests, 1);
    const slides = join(dir, "slides");
    await cli([
      "init",
      slides,
      "--template",
      "slideshow",
      "--prompt",
      "A triceratops entering a very small gym",
      "--prompt",
      "The same triceratops bending the exercise bike",
      "--caption",
      "Leg day",
      "--caption",
      "Oops",
      "--duration",
      "2",
    ]);
    const story = await readRecipe(join(slides, "simple-video.json"));
    assert.equal(story.type, "story");
    if (story.type !== "story") throw Error("Expected story");
    assert.equal(story.shots.length, 2);
    assert.equal(story.shots[1]?.caption, "Oops");
    assert.ok(!story.character.includes("terrier"));
    const battle = join(dir, "battle");
    await cli([
      "init",
      battle,
      "--template",
      "comparison",
      "--hero",
      "A T. rex",
      "--opponent",
      "woolly mammoths",
      "--setting",
      "An open snowy valley",
    ]);
    const matchup = (await cli(["--project", battle, "plan"])).data;
    assert.equal(matchup.paidImageRequests, 7);
    assert.ok(matchup.assets[0].prompt.includes("T. rex"));
    assert.ok(!matchup.assets[0].prompt.includes("robot"));
    for (const args of [
      [],
      ["--template", "comparison", "--hero", "A rex"],
      ["--template", "slideshow", "--prompt", prompt],
      ["--local", "--prompt", prompt],
    ]) {
      const target = join(dir, "invalid");
      await assert.rejects(
        cli(["init", target, "--json", "--no-input", ...args]),
      );
      await assert.rejects(access(target));
    }
    const recipeFile = join(single, "simple-video.json"),
      raw = JSON.parse(await readFile(recipeFile, "utf8"));
    raw.video = {
      ...raw.video,
      width: 180,
      height: 320,
      fps: 24,
      motion: "static",
    };
    raw.duration = 2;
    await writeFile(recipeFile, JSON.stringify(raw));
    const rendered = await cli([
      "--project",
      single,
      "create",
      "--id",
      "prompt-fixture",
      "--provider",
      "fixture",
      "--quiet",
    ]);
    assert.equal(rendered.data.requests, 0);
    assert.equal(rendered.data.report.frames, 48);
    const run = JSON.parse(
      await readFile(
        join(single, ".simple-video", "runs", "prompt-fixture", "run.json"),
        "utf8",
      ),
    );
    assert.ok(run.plan.assets[0].prompt.includes(prompt));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("setup dry-run has no filesystem side effects and uses pinned bootstrap checksums", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-setup-plan-")),
    old = process.env.SIMPLE_VIDEO_HOME;
  try {
    process.env.SIMPLE_VIDEO_HOME = join(dir, "not-created");
    const plan = await setup({ dryRun: true });
    assert.equal(plan.executed, false);
    await assert.rejects(readFile(join(runtimePaths().home, "setup.json")));
    for (const [os, cpu] of [
      ["darwin", "arm64"],
      ["darwin", "x64"],
      ["linux", "x64"],
      ["linux", "arm64"],
      ["win32", "x64"],
    ] as const) {
      const artifact = uvArtifact(os, cpu);
      assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/);
      assert.ok(
        artifact.url.startsWith(
          "https://github.com/astral-sh/uv/releases/download/0.13.5/",
        ),
      );
    }
    assert.throws(() => uvArtifact("freebsd", "arm"), /Unsupported/);
  } finally {
    if (old === undefined) delete process.env.SIMPLE_VIDEO_HOME;
    else process.env.SIMPLE_VIDEO_HOME = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test("setup refuses unapproved downloads before creating its runtime directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-setup-consent-")),
    home = join(dir, "runtime"),
    old = process.env.SIMPLE_VIDEO_HOME;
  try {
    process.env.SIMPLE_VIDEO_HOME = home;
    await assert.rejects(setup({}), (e: unknown) => {
      assert.ok(e instanceof CliError);
      assert.equal(e.code, "CONFIRMATION_REQUIRED");
      return true;
    });
    for (const flags of [
      [],
      ["--json"],
      ["--no-input"],
      ["--human", "--no-input"],
      ["--quiet"],
    ]) {
      await assert.rejects(
        cli(["--home", home, ...flags, "setup"]),
        (e: unknown) => {
          const error = e as { code: number; stdout: string; stderr: string };
          assert.equal(error.code, 2);
          assert.equal(error.stdout, "");
          if (flags.includes("--human")) {
            assert.match(error.stderr, /Install location:/);
            assert.match(error.stderr, /approval/);
            assert.doesNotMatch(error.stderr, /Continue with setup\?/);
          } else {
            const failure = JSON.parse(error.stderr);
            assert.equal(failure.error.code, "CONFIRMATION_REQUIRED");
            assert.equal(failure.error.details.executed, false);
            assert.equal(failure.error.details.plan.paths.home, home);
          }
          return true;
        },
      );
    }
    await assert.rejects(access(home));
    const preview = await cli([
      "--home",
      home,
      "setup",
      "--dry-run",
      "--json",
      "--no-input",
    ]);
    assert.equal(preview.data.executed, false);
    const runtimeOnly = await cli([
      "--home",
      home,
      "setup",
      "--runtime-only",
      "--dry-run",
      "--yes",
    ]);
    assert.equal(runtimeOnly.data.runtimeOnly, true);
    assert.equal(runtimeOnly.data.authentication, undefined);
    await assert.rejects(
      cli(["--home", home, "setup", "--runtime-only"]),
      /CONFIRMATION_REQUIRED/,
    );
    await assert.rejects(access(home));
  } finally {
    if (old === undefined) delete process.env.SIMPLE_VIDEO_HOME;
    else process.env.SIMPLE_VIDEO_HOME = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "setup --yes is required to start an unattended installer; dry-run still wins",
  { skip: process.platform === "win32" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "simple-video-setup-yes-")),
      marker = join(dir, "installer-started"),
      uv = join(dir, "fake-uv");
    try {
      // Stop at uv's version check. No package installs or network calls occur.
      await writeFile(
        uv,
        `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); process.exit(1);\n`,
      );
      await chmod(uv, 0o700);
      const args = [
        "--home",
        join(dir, "runtime"),
        "--json",
        "--no-input",
        "setup",
        "--yes",
        "--storage",
        "env",
        "--skip-model",
        "--uv",
        uv,
      ];
      const preview = await cli([...args, "--dry-run"]);
      assert.equal(preview.data.executed, false);
      await assert.rejects(access(marker));
      await assert.rejects(cli(args), (e: unknown) => {
        const error = e as { stderr: string };
        const events = error.stderr
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(events[0].event, "progress");
        assert.equal(events[0].step, "uv");
        assert.equal(events.at(-1).ok, false);
        assert.notEqual(events.at(-1).error.code, "CONFIRMATION_REQUIRED");
        return true;
      });
      assert.equal(await readFile(marker, "utf8"), "started");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("readable output is available for humans and explicit JSON stays parseable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-output-"));
  try {
    const invoke = (args: string[]) =>
      exec(process.execPath, [bin, ...args], {
        env: {
          ...process.env,
          OPENAI_API_KEY: "",
          SIMPLE_VIDEO_CONFIG_DIR: join(
            tmpdir(),
            `simple-video-empty-config-${process.pid}`,
          ),
        },
        timeout: 60_000,
      });
    const initialized = await invoke(["--human", "init", dir, "--local"]);
    assert.match(initialized.stdout, /Project created/);
    assert.match(initialized.stdout, /simple-video\.json/);
    assert.doesNotMatch(initialized.stdout, /"ok"/);
    const plan = await invoke(["--human", "--project", dir, "plan"]);
    assert.match(plan.stdout, /Paid image requests: 0/);
    assert.doesNotMatch(plan.stdout, /\$3\.00/);
    const piped = await cli(["--project", dir, "plan"]);
    assert.equal(piped.ok, true);
    const json = await cli(["--project", dir, "plan", "--json"]);
    assert.equal(json.data.paidImageRequests, 0);
    const preview = await invoke([
      "--human",
      "setup",
      "--dry-run",
      "--skip-model",
    ]);
    assert.match(preview.stdout, /deferred until the first parallax render/);
    assert.match(preview.stdout, /Nothing was downloaded or installed/);
    await assert.rejects(
      invoke(["--human", "status", "--run", "../outside"]),
      (e: unknown) => {
        const error = e as { stderr: string };
        assert.match(error.stderr, /^Error: Run ID/);
        assert.doesNotMatch(error.stderr, /"ok"/);
        return true;
      },
    );
    await assert.rejects(invoke(["--human", "--json", "setup", "--dry-run"]));
    const recipeFile = join(dir, "simple-video.json"),
      invalid = JSON.parse(await readFile(recipeFile, "utf8"));
    invalid.video.width = 0;
    await writeFile(recipeFile, JSON.stringify(invalid));
    await assert.rejects(
      invoke(["--human", "--project", dir, "plan"]),
      (e: unknown) => {
        const error = e as { stderr: string };
        assert.match(error.stderr, /Recipe validation failed/);
        assert.match(error.stderr, /video\.width:/);
        assert.doesNotMatch(error.stderr, /"code":/);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("local CLI create, cached rerender and export work from a foreign cwd without credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-e2e-"));
  try {
    const demo = await initProject(join(dir, "demo"), "loop", true);
    const photosDir = join(demo.directory, "photos");
    await cli(
      ["init", dir, "--photo", "loop.png", "--caption", "Local photo"],
      photosDir,
    );
    const path = join(dir, "simple-video.json"),
      raw = JSON.parse(await readFile(path, "utf8"));
    assert.equal(raw.image.files.loop, join("demo", "photos", "loop.png"));
    assert.equal(raw.caption, "Local photo");
    raw.video = {
      ...raw.video,
      width: 180,
      height: 320,
      fps: 24,
      motion: "static",
    };
    raw.duration = 2;
    await writeFile(path, JSON.stringify(raw));
    const create = [
      "--project",
      dir,
      "create",
      "--id",
      "local-smoke",
      "--quiet",
      "--output",
      join(dir, "review"),
    ];
    const created = await cli(create, tmpdir());
    assert.equal(created.data.status, "ready");
    assert.equal(created.data.requests, 0);
    assert.equal(created.data.report.frames, 48);
    const variant = await cli(
      [
        "--project",
        dir,
        "render",
        "--run",
        "local-smoke",
        "--motion",
        "zoom",
        "--quiet",
      ],
      tmpdir(),
    );
    assert.equal(variant.data.paidRequests, 0);
    assert.notEqual(variant.data.report.sha256, created.data.report.sha256);
    const out = created.data.export;
    await access(created.data.contactSheet);
    const resumed = await cli(create, tmpdir());
    assert.equal(resumed.data.export.video, out.video);
    await rm(out.manifest);
    const resumedWithoutManifest = await cli(create, tmpdir());
    assert.equal(resumedWithoutManifest.data.export.manifest, out.manifest);
    const exportedVariant = await cli(
      [
        "--project",
        dir,
        "export",
        "--run",
        "local-smoke",
        "--variant",
        variant.data.variant,
        "--output",
        join(dir, "variants-review"),
      ],
      tmpdir(),
    );
    assert.equal(exportedVariant.data.sha256, variant.data.report.sha256);
    assert.equal(out.published, false);
    assert.equal(hash(await readFile(out.video)), created.data.report.sha256);
    await assert.rejects(
      cli([
        "--project",
        dir,
        "export",
        "--run",
        "local-smoke",
        "--output",
        join(dir, "review"),
      ]),
      /EXPORT_EXISTS/,
    );
    await writeFile(out.manifest, '{"owner":"unrelated"}');
    await assert.rejects(cli(create, tmpdir()), /EXPORT_EXISTS/);
    assert.equal(await readFile(out.manifest, "utf8"), '{"owner":"unrelated"}');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("invalid recipe fields and run traversal are rejected with structured errors", async () => {
  assert.throws(() =>
    SpecSchema.parse({ ...template("story"), unexpected: true }),
  );
  await assert.rejects(cli(["status", "--run", "../outside"]), (e: unknown) => {
    const error = e as { stderr: string };
    assert.equal(JSON.parse(error.stderr).ok, false);
    return true;
  });
});

test("the portable skill copies into a new directory and refuses overwrite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-skill-"));
  try {
    const destination = join(dir, "nested", "simple-video");
    const response = await cli(["skill", "--output", destination, "--json"]);
    assert.equal(response.data.destination, destination);
    const { stdout } = await exec(process.execPath, [bin, "skill", "--print"], {
      cwd: dir,
    });
    assert.equal(stdout, await readFile(join(destination, "SKILL.md"), "utf8"));
    assert.match(
      await readFile(join(destination, "SKILL.md"), "utf8"),
      /name: simple-video/,
    );
    await assert.rejects(
      cli(["skill", "--output", destination]),
      /already exists/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("next hints repeat the npx invocation an agent used, and stay bare otherwise", () => {
  const saved = {
    command: process.env.npm_command,
    pkg: process.env.npm_config_package,
  };
  try {
    delete process.env.npm_command;
    delete process.env.npm_config_package;
    assert.equal(cliCommand("setup"), "simple-video setup");
    process.env.npm_command = "exec";
    process.env.npm_config_package = "@simple-post/video@^0.4";
    assert.equal(
      cliCommand("auth login"),
      "npx --yes --package '@simple-post/video@^0.4' simple-video auth login",
    );
    process.env.npm_config_package = "@simple-post/video@0.4.1";
    assert.equal(
      cliCommand(),
      "npx --yes --package @simple-post/video@0.4.1 simple-video",
    );
    process.env.npm_config_package = "@simple-post/video;rm -rf /";
    assert.equal(cliCommand(), "simple-video");
    process.env.npm_config_package = "other-package";
    assert.equal(cliCommand(), "simple-video");
  } finally {
    for (const [key, value] of [
      ["npm_command", saved.command],
      ["npm_config_package", saved.pkg],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});
test("local plans report the files that will render, not generation settings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "simple-video-local-plan-"));
  try {
    await cli(["init", join(dir, "demo"), "--local"]);
    const demo = await cli(["--project", join(dir, "demo"), "plan"]);
    assert.equal(demo.data.imageSource, "local");
    assert.equal(demo.data.imageModel, undefined);
    assert.match(demo.data.localFiles.loop, /photos[/\\]loop\.png$/);
    assert.match(demo.data.descriptions[0].prompt, /^Local demo artwork/);
    const story = await initProject(join(dir, "story"), "story", true);
    const photos = join(story.directory, "photos");
    await cli(
      [
        "init",
        join(dir, "slides"),
        "--photo",
        "shot-0.png",
        "--photo",
        "shot-1.png",
      ],
      photos,
    );
    const raw = JSON.parse(
      await readFile(join(dir, "slides", "simple-video.json"), "utf8"),
    );
    assert.ok(raw.shots.every((s: object) => !("referencePrevious" in s)));
    const slides = await cli(["--project", join(dir, "slides"), "plan"]);
    assert.equal(slides.data.imageSource, "local");
    assert.deepEqual(Object.keys(slides.data.localFiles), ["shot-0", "shot-1"]);
    const generated = await cli([
      "init",
      join(dir, "generated"),
      "--prompt",
      "A lighthouse at dusk",
    ]);
    assert.equal(generated.ok, true);
    const plan = await cli(["--project", join(dir, "generated"), "plan"]);
    assert.equal(plan.data.imageSource, "openai");
    assert.equal(typeof plan.data.imageModel, "string");
    assert.equal(plan.data.localFiles, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("unknown flags name the running version so agents can spot an old CLI", async () => {
  const pkg = JSON.parse(
    await readFile(
      fileURLToPath(new URL("../../package.json", import.meta.url)),
      "utf8",
    ),
  );
  await assert.rejects(
    cli(["doctor", "--no-such-flag", "--json"]),
    (e: unknown) => {
      const error = JSON.parse((e as { stderr: string }).stderr.trim());
      assert.equal(error.error.code, "INVALID_INPUT");
      assert.match(
        error.error.message,
        new RegExp(`simple-video ${pkg.version.replaceAll(".", "\\.")}`),
      );
      assert.match(error.error.message, /--version/);
      return true;
    },
  );
});

test("DepthFlow keeps both axes orthographic without changing travel or direction", () => {
  for (const axis of ["horizontal", "vertical"] as const) {
    for (const direction of [1, -1]) {
      assert.deepEqual(depthflowMotion(axis, 0.105, direction), [
        axis,
        "-i",
        "0.105",
        "--isometric",
        "1",
        direction === 1 ? "--forward" : "--reverse",
        "--linear",
        "--no-loop",
      ]);
    }
  }
});
