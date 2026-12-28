export interface Page {
  number: number;
  text: string;
}
export interface Passage {
  page: number;
  start: number;
  end: number;
  text: string;
  label: string;
}

const GOAL = 900;
const OVERLAP = 180;

/** Readable text: words that were split at the end of a line are joined again. */
export const tidy = (text: string) => text.replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, "$1$2").replace(/\s+/g, " ").trim();

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** Sentences with their place. Blank lines and list items also end one, because contracts and manuals often have no full stops. */
export function sentences(text: string): [number, number][] {
  const found: [number, number][] = [];
  for (const block of text.matchAll(/(?:(?!\n\s*\n|\n\s*(?:[-•*▪]|\d+[.)])\s)[\s\S])+/g)) {
    for (const { segment, index } of segmenter.segment(block[0].replace(/\n/g, " "))) {
      const lead = segment.length - segment.trimStart().length;
      const start = block.index + index + lead;
      const end = block.index + index + segment.trimEnd().length;
      // Numbers of sections like "3." are not sentences of their own.
      if (end > start) found.push([start, end]);
    }
  }
  const joined: [number, number][] = [];
  for (const span of found) {
    const last = joined.at(-1);
    if (last && last[1] - last[0] < 12 && !text.slice(last[1], span[0]).includes("\n")) last[1] = span[1];
    else joined.push([...span]);
  }
  return joined;
}

/** Cuts a page into passages of a few sentences. Neighbours share a little, so nothing is lost at a cut. */
export function cut(page: Page, label: (start: number) => string): Passage[] {
  const pieces = sentences(page.text).flatMap(([start, end]): [number, number][] => {
    // A table without any stop can be one endless "sentence".
    if (end - start <= GOAL * 1.5) return [[start, end]];
    const parts: [number, number][] = [];
    for (let at = start; at < end; ) {
      let stop = Math.min(end, at + GOAL);
      if (stop < end) stop = Math.max(page.text.lastIndexOf(" ", stop), page.text.lastIndexOf("\n", stop), at + GOAL / 2);
      parts.push([at, stop]);
      at = stop;
    }
    return parts;
  });
  const isHeading = (at: number) => /^#{1,6} /.test(page.text.slice(at, at + 7)) && (at === 0 || page.text[at - 1] === "\n");
  const passages: Passage[] = [];
  for (let from = 0; from < pieces.length; ) {
    let to = from;
    // A new heading starts a new passage, so one passage is about one thing.
    while (to + 1 < pieces.length && pieces[to + 1]![1] - pieces[from]![0] <= GOAL && !isHeading(pieces[to + 1]![0])) to++;
    const [start, end] = [pieces[from]![0], pieces[to]![1]];
    const text = tidy(page.text.slice(start, end));
    if (/[\p{L}\p{N}]/u.test(text)) passages.push({ page: page.number, start, end, text, label: label(start) });
    if (to === pieces.length - 1) break;
    let next = to + 1;
    while (!isHeading(pieces[to + 1]![0]) && next - 1 > from && end - pieces[next - 1]![0] <= OVERLAP) next--;
    from = next;
  }
  return passages;
}

const SMALL = new Set("the a an and or of to in on at is are was were be by for with from as it its this that these those he she they you your we our not no any all can may must will shall has have had do does if than then so such which who what when where how".split(" "));
export const words = (text: string) => (tidy(text).toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[.,]\d+)*/gu) ?? []).filter((word) => !SMALL.has(word));
const stem = (word: string) => (/\d/.test(word) ? word : word.replace(/(?:ing|ed|es|s|ly)$/, ""));

/** Sentences, but a table without full stops would be one endless sentence. There it is one to five lines in a row instead. */
function candidates(text: string): [number, number][] {
  return sentences(text).flatMap(([start, end]): [number, number][] => {
    const lines = [...text.slice(start, end).matchAll(/[^\n]+/g)].map((line): [number, number] => [start + line.index, start + line.index + line[0].length]);
    if (end - start < 240 || lines.length < 4) return [[start, end]];
    return lines.flatMap((_, i) => [1, 2, 3, 4, 5].flatMap((count): [number, number][] => (lines[i + count - 1] ? [[lines[i]![0], lines[i + count - 1]![1]]] : [])));
  });
}

/** The sentence of a passage that says most of what the answer says, if any does. Numbers count more than words. */
export function bestSentence(page: string, start: number, end: number, claim: string): [number, number] | undefined {
  const wanted = new Set(words(claim).map(stem));
  let best: [number, number] | undefined;
  let top = 0;
  for (const [from, to] of candidates(page.slice(start, end))) {
    const has = new Set(words(page.slice(start + from, start + to)).map(stem));
    let score = 0;
    for (const word of has) if (wanted.has(word)) score += /\d/.test(word) ? 3 : 1;
    score /= Math.sqrt(has.size + 4);
    if (score > top) [top, best] = [score, [start + from, start + to]];
  }
  return best;
}

/** Only the sentences that matter for a statement: those that share a number with it, and the ones that say most of the same. */
export function evidence(passage: string, claim: string): string {
  const numbers = new Set(claim.match(/\d+(?:[.,]\d+)*/g));
  const wanted = new Set(words(claim).map(stem));
  const ranked = sentences(passage).map(([start, end], at) => {
    const text = passage.slice(start, end);
    const shared = new Set(words(text).map(stem).filter((word) => wanted.has(word))).size;
    return { at, text, shared, number: (text.match(/\d+(?:[.,]\d+)*/g) ?? []).some((n) => numbers.has(n)) };
  });
  const top = new Set([...ranked].sort((a, b) => b.shared - a.shared).slice(0, 3));
  return ranked.filter((one) => one.number || (top.has(one) && one.shared > 0)).map((one) => one.text).join("\n");
}
