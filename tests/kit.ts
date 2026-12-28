import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ai } from "../server/ai.ts";
import { createApp } from "../server/app.ts";
import { Library } from "../server/library.ts";
import type { Chat, Message, Piece } from "../shared/types.ts";

export const DOCS = join(import.meta.dirname, "docs");
export const sample = (name: string) => readFile(join(DOCS, name));

export async function open(ai: Ai) {
  const folder = mkdtempSync(join(tmpdir(), "pagewise-"));
  const library = new Library(folder, ai);
  const server = createApp(library, ai);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api/${path}`, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as T };
  }
  const add = async (name: string, file: Buffer) => {
    const res = await fetch(`${base}/api/docs`, { method: "POST", headers: { "x-name": encodeURIComponent(name) }, body: new Uint8Array(file) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return {
    base, library, folder, call, add,
    async addSample(name: string): Promise<string> {
      const { body } = await add(name, await sample(name));
      await library.settled();
      return body.id;
    },
    chat: async (docs: string[] | null = null) => (await call<{ id: string }>("POST", "chats", { docs })).body.id,
    async ask(chat: string, question: string, more: object = {}): Promise<{ pieces: Piece[]; message: Message }> {
      const res = await fetch(`${base}/api/chats/${chat}/ask`, { method: "POST", body: JSON.stringify({ question, ...more }) });
      const text = await res.text();
      if (res.status !== 200) throw new Error(`${res.status} ${JSON.parse(text).error}`);
      const pieces = text.trim().split("\n").map((line) => JSON.parse(line) as Piece);
      const last = pieces.at(-1)!;
      if (last.type !== "done") throw new Error(JSON.stringify(last));
      return { pieces, message: last.message };
    },
    see: async (chat: string) => (await call<Chat>("GET", `chats/${chat}`)).body,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await library.settled();
      library.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
