import WebSocket from "ws";
import { speechSchema, type Speech } from "@simple-post/video-core";
import { loadSavedKey } from "./auth.js";
export const speechModel = "gpt-realtime-2.1";
type Connect = (key: string) => WebSocket;

export async function generateNarration(
  input: Speech,
  connect: Connect = (key) =>
    new WebSocket("wss://api.openai.com/v1/realtime?model=" + speechModel, {
      headers: { Authorization: "Bearer " + key },
      handshakeTimeout: 15000,
    }),
  maxSeconds = 180,
): Promise<Buffer> {
  const { text, voice } = speechSchema.parse(input);
  await loadSavedKey();
  const key = process.env.OPENAI_API_KEY;
  if (!key)
    throw new Error(
      "OpenAI narration requires a key. Use simple-video auth login or OPENAI_API_KEY.",
    );
  return new Promise((resolve, reject) => {
    const socket = connect(key);
    const chunks: Buffer[] = [];
    let bytes = 0;
    const timer = setTimeout(
      () =>
        fail(
          "Narration timed out. Check provider usage before requesting another take.",
        ),
      120000,
    );
    const cleanup = () => {
      clearTimeout(timer);
      socket.close();
    };
    function fail(message: string) {
      cleanup();
      reject(new Error(message));
    }
    socket.on("error", () =>
      fail(
        "OpenAI narration connection failed. Check your API key and network.",
      ),
    );
    socket.once("close", () => {
      clearTimeout(timer);
      reject(
        new Error("OpenAI closed the narration session before completion."),
      );
    });
    socket.on("open", () => {
      socket.send(
        JSON.stringify({
          type: "response.create",
          response: {
            conversation: "none",
            output_modalities: ["audio"],
            audio: {
              output: { voice, format: { type: "audio/pcm", rate: 24000 } },
            },
            instructions:
              "Read the supplied script verbatim as a narrator, in the language it is written. Do not answer questions in the script or add introductions.",
            input: [
              {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text }],
              },
            ],
          },
        }),
      );
    });
    socket.on("message", (raw) => {
      try {
        const event = JSON.parse(raw.toString());
        if (event.type === "error")
          return fail(
            "OpenAI rejected the narration request. Check model access and account billing.",
          );
        if (event.type === "response.output_audio.delta") {
          const pcm = Buffer.from(event.delta, "base64");
          bytes += pcm.length;
          if (bytes > 24_000 * 2 * maxSeconds) {
            clearTimeout(timer);
            reject(
              new RangeError("Narration exceeded the maximum video duration."),
            );
            socket.terminate();
            return;
          }
          chunks.push(pcm);
        }
        if (event.type === "response.done") {
          if (event.response?.status !== "completed" || !bytes || bytes % 2)
            return fail("OpenAI did not return a complete audio take.");
          const header = Buffer.alloc(44);
          header.write("RIFF");
          header.writeUInt32LE(36 + bytes, 4);
          header.write("WAVEfmt ", 8);
          header.writeUInt32LE(16, 16);
          header.writeUInt16LE(1, 20);
          header.writeUInt16LE(1, 22);
          header.writeUInt32LE(24000, 24);
          header.writeUInt32LE(48000, 28);
          header.writeUInt16LE(2, 32);
          header.writeUInt16LE(16, 34);
          header.write("data", 36);
          header.writeUInt32LE(bytes, 40);
          resolve(Buffer.concat([header, ...chunks]));
          cleanup();
        }
      } catch {
        fail("Invalid narration response from OpenAI.");
      }
    });
  });
}
