import type { Ai, Prompt } from "../server/ai.ts";
import { words } from "../server/passages.ts";
import type { Engine } from "../shared/types.ts";

/** A stand-in for the real models, so everything around them can be tested in seconds and without a graphics card. */
export class TinyAi implements Ai {
  engine: Engine = { state: "ready", name: "tiny", device: "test" };
  onChange = () => {};
  prompts: Prompt[] = [];
  /** What the next answer says instead of quoting a passage. */
  next: string | undefined;
  /** Waits between the words, to have time for pressing "Stop". */
  slow = 0;
  async start() {}
  async download() {}
  async stop() {}

  async embed(texts: string[], _as: string, progress?: (done: number) => void) {
    return texts.map((text, i) => {
      const vector = new Float32Array(256);
      for (const word of words(text)) {
        let hash = 7;
        for (const letter of word.slice(0, 5)) hash = (hash * 31 + letter.codePointAt(0)!) % 256;
        vector[hash]! += 1;
      }
      const length = Math.hypot(...vector) || 1;
      progress?.(i + 1);
      return vector.map((n) => n / length);
    });
  }

  async write(prompt: Prompt) {
    this.prompts.push(prompt);
    if (prompt.system.startsWith("You rewrite")) return `${prompt.text.match(/Person: (.*)/)![1]} ${prompt.text.match(/Last question: (.*)/)![1]}`;
    if (prompt.system.startsWith("You check")) return prompt.text.split("Statement: ")[1]!.includes("a year") ? "Corrected statement: It is a month." : "OK";
    const found = [...prompt.text.matchAll(/^\[(\d+)\] \(.*\)\n(.*)$/gm)];
    let text = this.next;
    if (!text && prompt.system.startsWith("You summarise")) text = found.slice(0, 2).map((one) => `- ${one[2]!.split(". ")[0]} [${one[1]}]`).join("\n");
    if (!text) {
      const asked = new Set(words(prompt.text.split("Question: ").at(-1)!));
      const sentences = found.flatMap((one) => one[2]!.split(/(?<=\.) /).map((sentence) => ({ n: one[1], sentence, score: words(sentence).filter((word) => asked.has(word)).length })));
      const best = sentences.sort((a, b) => b.score - a.score)[0]!;
      text = `${best.sentence} [${best.n}]`;
    }
    this.next = undefined;
    for (const part of text.match(/\S+\s*/g)!) {
      if (prompt.signal?.aborted) break;
      if (this.slow) await new Promise((resolve) => setTimeout(resolve, this.slow));
      prompt.onText?.(part);
    }
    return text;
  }
}
