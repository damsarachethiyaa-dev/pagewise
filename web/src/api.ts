import type { Piece } from "../../shared/types.ts";

const OFFLINE = "Pagewise is not running. Start it again on this computer.";

async function open(method: string, path: string, body?: BodyInit, more: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, { method, ...(body !== undefined && { body }), ...more });
  } catch (error) {
    if (more.signal?.aborted) throw error;
    throw new Error(OFFLINE);
  }
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Something went wrong. Please try again.");
  return res;
}

export const api = async <T = unknown>(method: string, path: string, body?: object): Promise<T> => (await open(method, path, body && JSON.stringify(body))).json();
export const upload = async (file: File): Promise<{ id: string; known: boolean }> => (await open("POST", "docs", file, { headers: { "x-name": encodeURIComponent(file.name) } })).json();

/** Reads an answer line by line while it is being written. */
export async function ask(chat: string, body: object, signal: AbortSignal, take: (piece: Piece) => void) {
  const res = await open("POST", `chats/${chat}/ask`, JSON.stringify(body), { signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let last: Piece | undefined;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (rest + value).split("\n");
    rest = lines.pop()!;
    for (const line of lines) take((last = JSON.parse(line) as Piece));
  }
  if (last?.type !== "done" && last?.type !== "error") throw new Error(OFFLINE);
}
