/**
 * Lo que comparten el hilo principal y el worker de MP3. No importa LAME: así la librería queda
 * solo en el worker y no se carga con la página.
 *
 * Protocolo: el hilo principal manda `start`, después un `chunk` por bloque de audio (y espera el
 * `ack` antes del siguiente, para no acumular bloques en memoria) y al final `end`, que responde
 * con el archivo.
 */

/**
 * Los videos traen AAC de 32 a 128 kbps (casi siempre 64): un MP3 de 128 kbps no pierde nada que
 * se note y pesa ~1 MB por minuto.
 */
export const MP3_KBPS = 128;

/** Muestras por canal de cada bloque: múltiplo de 1152 (un frame MP3), ~6,7 s a 44,1 kHz. */
export const CHUNK_SAMPLES = 1152 * 256;

export type Mp3WorkerRequest =
  | { type: "start"; channels: 1 | 2; sampleRate: number }
  | { type: "chunk"; channels: Int16Array[] }
  | { type: "end" };

export type Mp3WorkerReply =
  { type: "ack" } | { type: "done"; blob: Blob } | { type: "error"; message: string };

/** PCM en coma flotante (-1 a 1, lo que da Web Audio) a enteros de 16 bits, lo que pide LAME. */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}
