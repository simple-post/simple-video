import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { command } from "./io.js";

export async function mixTracks(
  video: string,
  duration: number,
  tracks: ReadonlyArray<{
    file: string;
    startSeconds: number;
    gainDb: number;
    voice?: boolean;
  }>,
) {
  if (!tracks.length) return;
  const args = ["-v", "error", "-y", "-i", video];
  const filters: string[] = [];
  for (const [i, t] of tracks.entries()) {
    const data = JSON.parse(
      await command("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_type:format=duration",
        "-of",
        "json",
        t.file,
      ]),
    );
    const seconds = Number(data.format.duration);
    if (
      !data.streams?.length ||
      !Number.isFinite(seconds) ||
      t.startSeconds >= seconds
    )
      throw new Error(
        "Choose an audio file with an excerpt inside its duration.",
      );
    if (t.voice && seconds - t.startSeconds > duration + 0.05)
      throw new Error(
        "Voiceover exceeds the cut. Extend the shots or shorten the narration.",
      );
    args.push("-i", t.file);
    filters.push(
      `[${i + 1}:a]atrim=start=${t.startSeconds}:duration=${duration},asetpts=PTS-STARTPTS,aresample=48000,volume=${t.gainDb}dB[a${i}]`,
    );
  }
  filters.push(
    `[0:a]${tracks.map((_, i) => `[a${i}]`).join("")}amix=inputs=${tracks.length + 1}:duration=first:normalize=0,alimiter=limit=0.94:level=false:latency=true[out]`,
  );
  const out = join(dirname(video), "mix.tmp.mp4");
  await command("ffmpeg", [
    ...args,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "0:v",
    "-map",
    "[out]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-ac",
    "2",
    "-ar",
    "48000",
    "-b:a",
    "192k",
    "-t",
    String(duration),
    "-movflags",
    "+faststart",
    out,
  ]);
  await rename(out, video);
}
