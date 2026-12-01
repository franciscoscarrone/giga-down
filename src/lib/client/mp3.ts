import { Mp3Encoder } from "@breezystack/lamejs";
import { MP3_KBPS, type Mp3WorkerReply, type Mp3WorkerRequest } from "./mp3-protocol";

/**
 * Codificación a MP3 con LAME (`@breezystack/lamejs`, JavaScript puro). Corre dentro de un Web
 * Worker (ver `mp3-encoder.worker.ts`) para no trabar la pantalla; acá no hay nada del DOM, así
 * que también se prueba en Node. El protocolo está en `mp3-protocol.ts`.
 */

/** Atiende los mensajes del worker. Separado de `self` para poder probarlo. */
export function createMp3Handler(
  reply: (message: Mp3WorkerReply) => void,
): (request: Mp3WorkerRequest) => void {
  let encoder: Mp3Encoder | undefined;
  let stereo = false;
  let parts: Uint8Array<ArrayBuffer>[] = [];

  // LAME reusa su buffer de salida entre llamadas: cada pedazo se copia.
  const keep = (data: Uint8Array) => {
    if (data.length > 0) parts.push(new Uint8Array(data));
  };

  return (request) => {
    try {
      switch (request.type) {
        case "start":
          encoder = new Mp3Encoder(request.channels, request.sampleRate, MP3_KBPS);
          stereo = request.channels === 2;
          parts = [];
          return;
        case "chunk": {
          if (!encoder) throw new Error("Llegó audio antes de empezar.");
          const [left, right] = request.channels;
          if (!left) throw new Error("Bloque de audio vacío.");
          keep(encoder.encodeBuffer(left, stereo ? (right ?? left) : undefined));
          reply({ type: "ack" });
          return;
        }
        case "end": {
          if (!encoder) throw new Error("Se terminó sin empezar.");
          keep(encoder.flush());
          reply({ type: "done", blob: new Blob(parts, { type: "audio/mpeg" }) });
          encoder = undefined;
          parts = [];
          return;
        }
      }
    } catch (error) {
      reply({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };
}
