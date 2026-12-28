import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { Piece, State } from "../shared/types.ts";
import type { Ai } from "./ai.ts";
import { answer, summary, wantsSummary } from "./answer.ts";
import type { Library } from "./library.ts";
import { PDFJS, Unreadable } from "./read.ts";

const DIST = join(import.meta.dirname, "..", "web", "dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".wasm": "application/wasm", ".bcmap": "application/octet-stream", ".ttf": "font/ttf", ".pfb": "application/octet-stream",
};
const LARGEST = 200 * 1024 * 1024;

class Problem extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createApp(library: Library, ai: Ai) {
  const listeners = new Set<ServerResponse>();
  const state = (): State => ({ engine: ai.engine, docs: library.docs(), chats: library.chats().filter((chat) => chat.title) });
  let waiting = false;
  const tell = () => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => {
      waiting = false;
      if (!server.listening) return;
      const data = `data: ${JSON.stringify(state())}\n\n`;
      for (const listener of listeners) listener.write(data);
    }, 40);
  };
  library.onChange = tell;
  ai.onChange = tell;

  // The documents are private. Only pages opened from this computer's own address may ask,
  // not another website that points its name to this computer.
  const names = new Set(["localhost", "127.0.0.1", "[::1]", ...(process.env.ALLOWED_HOSTS?.split(",").map((name) => name.trim()) ?? [])]);
  function checkVisitor(req: IncomingMessage) {
    const host = req.headers.host ?? "";
    if (!names.has(host.replace(/:\d+$/, ""))) throw new Problem(403, "This address is not allowed. Add it to ALLOWED_HOSTS.");
    const { origin } = req.headers;
    if (origin && new URL(origin).host !== host) throw new Problem(403, "This request came from another site.");
  }

  async function body(req: IncomingMessage, most: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      size += part.length;
      if (size > most) throw new Problem(413, `This file is larger than ${Math.round(most / 1024 / 1024)} MB.`);
      parts.push(part);
    }
    return Buffer.concat(parts);
  }
  async function json(req: IncomingMessage): Promise<Record<string, unknown>> {
    try {
      const value = JSON.parse((await body(req, 1_000_000)).toString("utf8"));
      if (typeof value === "object" && value) return value;
    } catch {}
    throw new Problem(400, "The request could not be read.");
  }
  const docsIn = (value: unknown): string[] | null => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : null);
  const needEngine = () => {
    if (ai.engine.state !== "ready") throw new Problem(409, "The AI is not ready yet.");
  };

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const [, , what, id, more] = url.pathname.split("/");
    const route = `${req.method} ${what}${id ? "/:id" : ""}${more ? `/${more}` : ""}`;
    const doc = () => library.doc(id!) ?? fail(404, "This document does not exist any more.");
    const chat = () => library.chat(id!) ?? fail(404, "This chat does not exist any more.");
    switch (route) {
      case "GET events": {
        res.writeHead(200, { "content-type": "text/event-stream" }).write(`data: ${JSON.stringify(state())}\n\n`);
        listeners.add(res);
        req.on("close", () => listeners.delete(res));
        return res;
      }
      case "POST engine":
        if (ai.engine.state === "missing" || ai.engine.state === "failed") void ai.download().then(() => {
          if (ai.engine.state === "ready") library.resume();
        });
        return {};
      case "POST docs": {
        needEngine();
        const name = decodeURIComponent(String(req.headers["x-name"] ?? "Document")).replace(/[\p{C}/\\]/gu, " ").trim().slice(0, 200) || "Document";
        return await library.add(name, await body(req, LARGEST));
      }
      case "DELETE docs/:id":
        library.remove(doc().id);
        return {};
      case "GET docs/:id/file": {
        const { kind } = doc();
        res.writeHead(200, { "content-type": kind === "pdf" ? "application/pdf" : "application/octet-stream", "content-disposition": "attachment" });
        createReadStream(library.file(id!)).on("error", () => res.destroy()).pipe(res);
        return res;
      }
      case "GET docs/:id/text":
        return { text: library.page(doc().id, 1) ?? "" };
      case "POST chats":
        return { id: library.startChat(docsIn((await json(req)).docs)) };
      case "GET chats/:id":
        return chat();
      case "PATCH chats/:id":
        library.setDocs(chat().id, docsIn((await json(req)).docs));
        return {};
      case "DELETE chats/:id":
        library.removeChat(chat().id);
        return {};
      case "POST chats/:id/ask":
        needEngine();
        return await ask(req, res, chat(), await json(req));
    }
    throw new Problem(404, "This does not exist.");
  }

  async function ask(req: IncomingMessage, res: ServerResponse, chat: NonNullable<ReturnType<Library["chat"]>>, input: Record<string, unknown>) {
    const question = typeof input.question === "string" ? input.question.trim() : "";
    if (!question || question.length > 4000) throw new Problem(400, question ? "This question is too long." : "Write a question first.");
    const usable = library.docs().filter((doc) => doc.state === "ready" && (!chat.docs || chat.docs.includes(doc.id)));
    if (!usable.length) throw new Problem(409, "Choose at least one document for this chat.");
    const whole = typeof input.summary === "string" ? input.summary : usable.length === 1 && wantsSummary(question) ? usable[0]!.id : undefined;
    if (whole && !usable.some((doc) => doc.id === whole)) throw new Problem(404, "This document does not exist any more.");

    const gone = new AbortController();
    res.on("close", () => gone.abort());
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const send = (piece: Piece) => void (gone.signal.aborted || res.write(`${JSON.stringify(piece)}\n`));
    try {
      const turn = { library, ai, chat, question, signal: gone.signal, send };
      const { text, sources } = await (whole ? summary(turn, whole) : answer(turn));
      // Somebody who pressed "Stop" does not want half an answer in the chat.
      if (gone.signal.aborted || !library.chat(chat.id)) return res;
      send({ type: "done", ...library.save(chat.id, question, text, sources) });
    } catch (error) {
      if (gone.signal.aborted) return res;
      console.error(error);
      send({ type: "error", error: "The answer could not be written. Please ask again." });
    }
    res.end();
    return res;
  }

  async function page(url: URL, res: ServerResponse) {
    const viewer = url.pathname.match(/^\/pdfjs\/((?:cmaps|standard_fonts|wasm|iccs)\/[\w.-]+)$/)?.[1];
    let path = viewer ? join(PDFJS, viewer) : normalize(join(DIST, decodeURIComponent(url.pathname)));
    if (!viewer && (!path.startsWith(DIST + sep) || !extname(path))) path = join(DIST, "index.html");
    try {
      const file = await readFile(path);
      res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": path.includes(`${sep}assets${sep}`) ? "max-age=31536000, immutable" : "no-cache" }).end(file);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" }).end(path.endsWith("index.html") ? "The pages are not built yet. Run: npm run build" : "Not found");
    }
  }

  const server = createServer(async (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    // "connect-src 'self'": the page itself cannot send anything anywhere else.
    res.setHeader("content-security-policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'");
    try {
      checkVisitor(req);
      const url = new URL(req.url ?? "/", "http://here");
      if (!url.pathname.startsWith("/api/")) return await page(url, res);
      res.setHeader("cache-control", "no-store");
      const result = await api(req, res, url);
      if (result !== res) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      if (res.headersSent) return void res.end();
      const known = error instanceof Problem ? error.status : error instanceof Unreadable ? 422 : 0;
      if (!known) console.error(error);
      res.writeHead(known || 500, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ error: known ? (error as Error).message : "Something went wrong. Please try again." }));
    }
  });
  return server;
}

function fail(status: number, message: string): never {
  throw new Problem(status, message);
}
