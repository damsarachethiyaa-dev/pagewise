import { homedir } from "node:os";
import { join } from "node:path";
import { LocalAi } from "./ai.ts";
import { createApp } from "./app.ts";
import { Library } from "./library.ts";

const home = process.env.PAGEWISE_HOME ?? join(homedir(), ".pagewise");
const port = Number(process.env.PORT ?? 4700);
const ai = new LocalAi(join(home, "models"));
const library = new Library(home, ai);
const server = createApp(library, ai);

server.listen(port, process.env.HOST ?? "127.0.0.1", async () => {
  console.log(`Pagewise is running at http://localhost:${port}`);
  await ai.start();
  if (ai.engine.state === "ready") {
    console.log(`Ready: ${ai.engine.name} on ${ai.engine.device}`);
    library.resume();
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    server.closeAllConnections();
    server.close();
    await ai.stop();
    library.close();
    process.exit(0);
  });
}
