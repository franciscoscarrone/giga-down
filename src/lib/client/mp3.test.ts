import { describe, expect, it } from "vitest";
import { createMp3Handler } from "./mp3";
import { CHUNK_SAMPLES, toInt16, type Mp3WorkerReply } from "./mp3-protocol";

const SAMPLE_RATE = 44_100;

/** Un tono de 440 Hz, en enteros de 16 bits. */
function tone(seconds: number): Int16Array {
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
  }
  return toInt16(samples);
}

function setup() {
  const replies: Mp3WorkerReply[] = [];
  const handle = createMp3Handler((reply) => replies.push(reply));
  return { handle, replies };
}

async function finish(handle: ReturnType<typeof setup>["handle"], replies: Mp3WorkerReply[]) {
  handle({ type: "end" });
  const last = replies.at(-1);
  if (last?.type !== "done") throw new Error(`Se esperaba el MP3, llegó ${JSON.stringify(last)}`);
  return new Uint8Array(await last.blob.arrayBuffer());
}

describe("toInt16", () => {
  it("lleva -1…1 a todo el rango de 16 bits y recorta lo que se pasa", () => {
    expect([...toInt16(new Float32Array([0, 1, -1, 0.5, 2, -3]))]).toEqual([
      0, 32767, -32768, 16383, 32767, -32768,
    ]);
  });
});

describe("createMp3Handler", () => {
  it("codifica audio estéreo a un MP3 de 128 kbps", async () => {
    const { handle, replies } = setup();
    const left = tone(2);

    handle({ type: "start", channels: 2, sampleRate: SAMPLE_RATE });
    handle({ type: "chunk", channels: [left, left.slice()] });
    expect(replies).toEqual([{ type: "ack" }]);
    const mp3 = await finish(handle, replies);

    // Cada frame empieza con la sincronía 0xFFF: MPEG-1 Layer III sin CRC es FF FB.
    expect([mp3[0], mp3[1]]).toEqual([0xff, 0xfb]);
    // 128 kbps durante 2 s son 32 000 bytes (más un frame de relleno, como mucho).
    expect(mp3.length).toBeGreaterThan(30_000);
    expect(mp3.length).toBeLessThan(34_000);
  });

  it("acepta audio mono y varios bloques seguidos", async () => {
    const { handle, replies } = setup();
    const audio = tone(1.5);

    handle({ type: "start", channels: 1, sampleRate: SAMPLE_RATE });
    for (let start = 0; start < audio.length; start += CHUNK_SAMPLES / 8) {
      handle({ type: "chunk", channels: [audio.subarray(start, start + CHUNK_SAMPLES / 8)] });
    }
    const mp3 = await finish(handle, replies);

    expect(replies.filter((r) => r.type === "ack").length).toBe(
      Math.ceil(audio.length / (CHUNK_SAMPLES / 8)),
    );
    // Sin bit de "modo": el byte 3 trae el canal en los dos bits altos (11 = mono).
    expect(mp3[3]! >> 6).toBe(0b11);
    expect(mp3.length).toBeGreaterThan(22_000);
  });

  it("responde con un error si le llega audio sin empezar", () => {
    const { handle, replies } = setup();
    handle({ type: "chunk", channels: [tone(0.1)] });
    expect(replies).toEqual([{ type: "error", message: "Llegó audio antes de empezar." }]);
  });
});
