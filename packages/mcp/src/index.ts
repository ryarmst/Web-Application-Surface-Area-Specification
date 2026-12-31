import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.js";
import type { ModelSource } from "./source.js";

export { createServer } from "./server.js";
export { combineSources, folderSource, storeSource, type LoadedApp, type ModelSource, type StoreSourceOptions } from "./source.js";

/**
 * Serves the tools over standard input and output. Resolves when the client closes
 * its end or the process is told to stop. Nothing else may write to standard output.
 */
export async function serve(source: ModelSource, onError?: (err: Error) => void): Promise<void> {
  const handle = serveStdio(() => createServer(source), onError ? { onerror: onError } : {});
  await new Promise<void>((done) => {
    const stop = () => {
      process.stdin.off("end", stop).off("close", stop);
      process.off("SIGINT", stop).off("SIGTERM", stop);
      done();
    };
    process.stdin.once("end", stop).once("close", stop);
    process.once("SIGINT", stop).once("SIGTERM", stop);
  });
  await handle.close();
}
