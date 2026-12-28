import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { getLlama, LlamaChatSession, LlamaLogLevel, QwenChatWrapper, type ChatHistoryItem, type Llama, type LlamaContextSequence, type LlamaEmbeddingContext } from "node-llama-cpp";
import type { Engine } from "../shared/types.ts";

export interface Prompt {
  system: string;
  history?: { question: string; answer: string }[];
  text: string;
  longest: number;
  onText?: (text: string) => void;
  signal?: AbortSignal;
}

/** What Pagewise needs from an AI. The tests bring a tiny one of their own. */
export interface Ai {
  engine: Engine;
  onChange: () => void;
  start(): Promise<void>;
  /** Fetches what is missing, then starts. */
  download(): Promise<void>;
  embed(texts: string[], as: "question" | "passage", progress?: (done: number) => void): Promise<Float32Array[]>;
  write(prompt: Prompt): Promise<string>;
  stop(): Promise<void>;
}

const HUB = "https://huggingface.co/Qwen";
const FILES = {
  writer: { url: `${HUB}/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf`, bytes: 2_497_280_256, hash: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5" },
  finder: { url: `${HUB}/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf`, bytes: 639_150_592, hash: "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439" },
};
const CONTEXT = 8192;

/** One after the other: the graphics card can only think about one thing at a time. */
class Queue {
  #last: Promise<unknown> = Promise.resolve();
  add<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#last.then(work, work);
    this.#last = next.catch(() => {});
    return next;
  }
}

/** Two open models that run on this computer: a small one that finds passages, and one that writes. */
export class LocalAi implements Ai {
  engine: Engine = { state: "starting" };
  onChange = () => {};
  #folder: string;
  #queue = new Queue();
  #llama?: Llama;
  #finder?: LlamaEmbeddingContext;
  #writer?: LlamaContextSequence;
  #abort = new AbortController();

  constructor(folder: string) {
    this.#folder = folder;
  }

  #set(engine: Engine) {
    this.engine = engine;
    this.onChange();
  }

  /** Another model file can be used by naming it in PAGEWISE_MODEL. */
  get #writerPath() {
    return process.env.PAGEWISE_MODEL ?? this.#path(FILES.writer);
  }
  #path = (file: { url: string }) => join(this.#folder, basename(file.url));
  get #missing() {
    return [FILES.finder, ...(process.env.PAGEWISE_MODEL ? [] : [FILES.writer])].filter((file) => !existsSync(this.#path(file)));
  }

  async start() {
    const missing = this.#missing;
    if (missing.length) return this.#set({ state: "missing", bytes: missing.reduce((sum, file) => sum + file.bytes, 0) });
    this.#set({ state: "starting" });
    try {
      // "never": use the ready-made engine and do not try to compile one on somebody's computer.
      this.#llama = await getLlama({ build: "never", logLevel: LlamaLogLevel.error, logger: (level, text) => !text.includes("control-looking token") && console.error(`[engine ${level}] ${text}`) });
      const finder = await this.#llama.loadModel({ modelPath: this.#path(FILES.finder) });
      this.#finder = await finder.createEmbeddingContext({ contextSize: 1024 });
      const writer = await this.#llama.loadModel({ modelPath: this.#writerPath });
      this.#writer = (await writer.createContext({ contextSize: { max: CONTEXT }, flashAttention: true })).getSequence();
      // The first run prepares the graphics card, which takes seconds. Better now than at the first question.
      await this.write({ system: "You are helpful.", text: "word ".repeat(600), longest: 1 });
      await this.embed(["ready"], "passage");
      const [device] = this.#llama.gpu ? await this.#llama.getGpuDeviceNames() : [];
      this.#set({ state: "ready", name: basename(this.#writerPath).replace(/\.gguf$/i, ""), device: device ?? "processor" });
    } catch (error) {
      console.error(error);
      this.#set({ state: "failed", error: "The AI could not start. Close other programs that use much memory, then start Pagewise again." });
    }
  }

  async download() {
    if (this.engine.state === "downloading") return;
    if (!this.#missing.length) return this.start();
    mkdirSync(this.#folder, { recursive: true });
    const files = this.#missing;
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    let before = 0;
    let shown = 0;
    try {
      for (const file of files) {
        await this.#fetch(file, (done) => {
          if (Date.now() - shown < 400) return;
          shown = Date.now();
          this.#set({ state: "downloading", done: before + done, bytes });
        });
        before += file.bytes;
      }
    } catch (error) {
      if (this.#abort.signal.aborted) return;
      console.error(error);
      return this.#set({ state: "failed", error: "The download stopped. Check the internet connection and the free space, then try again. It goes on where it stopped." });
    }
    await this.start();
  }

  /** Goes on where an earlier download stopped, and only accepts exactly the expected file. */
  async #fetch(file: { url: string; bytes: number; hash: string }, progress: (done: number) => void) {
    const path = this.#path(file);
    const part = `${path}.part`;
    let have = existsSync(part) ? statSync(part).size : 0;
    if (have > file.bytes) {
      rmSync(part);
      have = 0;
    }
    if (have < file.bytes) {
      const res = await fetch(file.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: this.#abort.signal });
      if (!res.ok || !res.body) throw new Error(`${file.url}: ${res.status}`);
      if (res.status !== 206) have = 0;
      await pipeline(res.body, async function* (source) {
        for await (const piece of source as AsyncIterable<Uint8Array>) {
          have += piece.length;
          progress(have);
          yield piece;
        }
      }, createWriteStream(part, { flags: have ? "a" : "w" }));
    }
    const hash = createHash("sha256");
    await pipeline(createReadStream(part), hash);
    if (hash.digest("hex") !== file.hash) {
      rmSync(part);
      throw new Error(`${basename(path)} arrived damaged`);
    }
    renameSync(part, path);
  }

  async embed(texts: string[], as: "question" | "passage", progress?: (done: number) => void) {
    const vectors: Float32Array[] = [];
    for (const text of texts) {
      const input = as === "question" ? `Instruct: Given a question, retrieve passages of the document that answer it\nQuery: ${text}` : text;
      // Queued one by one, so a question does not wait until a whole book is read.
      vectors.push(await this.#queue.add(async () => normal((await this.#finder!.getEmbeddingFor(input.slice(0, 3000))).vector)));
      progress?.(vectors.length);
    }
    return vectors;
  }

  write({ system, history = [], text, longest, onText, signal }: Prompt) {
    return this.#queue.add(async () => {
      signal?.throwIfAborted();
      const session = new LlamaChatSession({ contextSequence: this.#writer!, chatWrapper: new QwenChatWrapper({ thoughts: "discourage" }), systemPrompt: system });
      try {
        session.setChatHistory([
          { type: "system", text: system },
          ...history.flatMap(({ question, answer }): ChatHistoryItem[] => [{ type: "user", text: question }, { type: "model", response: [answer] }]),
        ]);
        return await session.prompt(text, { temperature: 0.1, topP: 0.9, seed: 1, maxTokens: longest, repeatPenalty: { penalty: 1.05, lastTokens: 48 }, stopOnAbortSignal: true, ...(onText && { onTextChunk: onText }), ...(signal && { signal }) });
      } finally {
        session.dispose({ disposeSequence: false });
      }
    });
  }

  async stop() {
    this.#abort.abort();
    await this.#llama?.dispose();
  }
}

function normal(vector: readonly number[]): Float32Array {
  const length = Math.hypot(...vector) || 1;
  return Float32Array.from(vector, (n) => n / length);
}
