import { ValidationEngine } from "./engine";
import type { FromWorker, ToWorker } from "./protocol";

// The worker's global scope, typed without pulling the WebWorker lib into a DOM program.
const scope = self as unknown as { onmessage: (event: MessageEvent<ToWorker>) => void; postMessage(message: FromWorker): void };
const engine = new ValidationEngine();
scope.onmessage = (event) => scope.postMessage(engine.handle(event.data));
