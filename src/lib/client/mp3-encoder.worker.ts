import { createMp3Handler } from "./mp3";
import type { Mp3WorkerReply, Mp3WorkerRequest } from "./mp3-protocol";

/**
 * Web Worker que codifica a MP3. La lógica está en `mp3.ts`, que es lo único que carga LAME: la
 * librería no viaja con la página.
 */

// Los tipos del proyecto son los del DOM: en un worker, `postMessage` no lleva origen.
const scope = self as unknown as {
  postMessage(message: Mp3WorkerReply): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<Mp3WorkerRequest>) => void,
  ): void;
};

const handle = createMp3Handler((message) => scope.postMessage(message));
scope.addEventListener("message", (event) => handle(event.data));
