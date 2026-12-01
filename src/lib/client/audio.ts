import { qualityRank, type MediaItem, type MediaResult, type MediaVariant } from "@/core/types";
import { filenameBase } from "./download";
import { CHUNK_SAMPLES, toInt16, type Mp3WorkerReply, type Mp3WorkerRequest } from "./mp3-protocol";

/**
 * "Solo audio (MP3)": se baja el video como siempre y en el dispositivo se le saca el sonido.
 *
 * 1. El navegador decodifica el audio del MP4 (`decodeAudioData`). Los tres CDN mandan AAC
 *    estéreo a 44,1 kHz.
 * 2. Un Web Worker lo codifica a MP3 por bloques (`mp3.ts`).
 *
 * No pasa nada por nuestro servidor. Lo único que cuesta es memoria: el audio decodificado ocupa
 * ~21 MB por minuto, por eso hay un tope de duración.
 */

/** Más largo que esto, el audio decodificado pasa de ~210 MB y un iPhone puede cerrar la pestaña. */
export const MAX_AUDIO_SECONDS = 10 * 60;

/** Frecuencia de salida: la de los tres CDN. `decodeAudioData` convierte cualquier otra a esta. */
const SAMPLE_RATE = 44_100;

export type AudioAvailability = "ok" | "no-audio" | "too-long";

/** ¿Se le puede sacar el audio a este video? Sin dato de audio o de duración, se intenta. */
export function audioAvailability(item: MediaItem): AudioAvailability {
  if (item.hasAudio === false) return "no-audio";
  if ((item.durationSeconds ?? 0) > MAX_AUDIO_SECONDS) return "too-long";
  return "ok";
}

/**
 * Variante de la que se saca el audio. En X el audio mejora con la calidad del video (32, 64 y
 * 128 kbps en baja, estándar y HD); en TikTok e Instagram es el mismo en todas. Alcanza con HD:
 * la más liviana desde HD para arriba o, si no hay, la mejor que haya.
 */
export function audioSourceVariant(item: MediaItem): MediaVariant | undefined {
  const clean = item.variants
    .filter((v) => !v.watermark)
    .sort((a, b) => qualityRank(a.quality) - qualityRank(b.quality));
  return clean.find((v) => qualityRank(v.quality) >= qualityRank("hd")) ?? clean.at(-1);
}

export function buildAudioFilename(media: MediaResult, item: MediaItem): string {
  return `${filenameBase(media, item)}.mp3`;
}

export class AudioError extends Error {
  constructor(
    /** decode: no se pudo leer el audio · encode: falló el MP3 · unsupported: navegador viejo. */
    readonly kind: "decode" | "encode" | "unsupported",
    message?: string,
    options?: ErrorOptions,
  ) {
    super(message ?? kind, options);
    this.name = "AudioError";
  }
}

type OfflineContextConstructor = new (
  channels: number,
  length: number,
  sampleRate: number,
) => OfflineAudioContext;

/** Decodifica la pista de audio de un MP4 (o cualquier formato que entienda el navegador). */
export async function decodeAudio(data: ArrayBuffer): Promise<AudioBuffer> {
  const Context =
    globalThis.OfflineAudioContext ??
    (globalThis as { webkitOfflineAudioContext?: OfflineContextConstructor })
      .webkitOfflineAudioContext;
  if (!Context) throw new AudioError("unsupported", "El navegador no tiene Web Audio.");

  // El contexto solo se usa para decodificar: su largo (1 muestra) no limita lo que devuelve.
  const context = new Context(2, 1, SAMPLE_RATE);
  return new Promise<AudioBuffer>((resolve, reject) => {
    // La forma con callbacks es la que anda en todos los Safari; la promesa se ignora.
    const result = context.decodeAudioData(data, resolve, (error) =>
      reject(new AudioError("decode", "No se pudo decodificar el audio.", { cause: error })),
    ) as Promise<AudioBuffer> | undefined;
    void result?.catch(() => undefined);
  });
}

/** Espera la próxima respuesta del worker. */
function nextReply(worker: Worker, signal: AbortSignal | undefined): Promise<Mp3WorkerReply> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onMessage = (event: MessageEvent<Mp3WorkerReply>) => {
      cleanup();
      if (event.data.type === "error") reject(new AudioError("encode", event.data.message));
      else resolve(event.data);
    };
    const onError = (event: ErrorEvent) => {
      cleanup();
      reject(new AudioError("encode", event.message || "El worker de MP3 falló."));
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface AudioProgressOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number | undefined) => void;
}

/** Codifica el audio decodificado a MP3 en un Web Worker, bloque por bloque. */
export async function encodeMp3(
  audio: AudioBuffer,
  { signal, onProgress }: AudioProgressOptions = {},
): Promise<Blob> {
  signal?.throwIfAborted();
  const channels: 1 | 2 = audio.numberOfChannels >= 2 ? 2 : 1;

  let worker: Worker;
  try {
    worker = new Worker(new URL("./mp3-encoder.worker.ts", import.meta.url), { type: "module" });
  } catch (error) {
    throw new AudioError("unsupported", "El navegador no pudo abrir el worker.", { cause: error });
  }

  const send = (request: Mp3WorkerRequest, transfer: Transferable[] = []) =>
    worker.postMessage(request, transfer);

  try {
    send({ type: "start", channels, sampleRate: audio.sampleRate });
    onProgress?.(0);

    for (let start = 0; start < audio.length; start += CHUNK_SAMPLES) {
      const end = Math.min(start + CHUNK_SAMPLES, audio.length);
      const chunk = Array.from({ length: channels }, (_, channel) =>
        toInt16(audio.getChannelData(channel).subarray(start, end)),
      );
      const reply = nextReply(worker, signal);
      send(
        { type: "chunk", channels: chunk },
        chunk.map((c) => c.buffer),
      );
      await reply;
      onProgress?.(end / audio.length);
    }

    const reply = nextReply(worker, signal);
    send({ type: "end" });
    const done = await reply;
    if (done.type !== "done") throw new AudioError("encode", "El worker no devolvió el MP3.");
    return done.blob;
  } finally {
    worker.terminate();
  }
}

/** Video (MP4) → archivo MP3. El progreso es el de la codificación; la decodificación no lo da. */
export async function videoToMp3(
  video: Blob,
  filename: string,
  options: AudioProgressOptions = {},
): Promise<File> {
  options.onProgress?.(undefined);
  const audio = await decodeAudio(await video.arrayBuffer());
  options.signal?.throwIfAborted();
  if (audio.length === 0) throw new AudioError("decode", "El video no tiene audio.");
  const mp3 = await encodeMp3(audio, options);
  return new File([mp3], filename, { type: "audio/mpeg" });
}
