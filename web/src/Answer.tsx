import { Fragment, type ReactNode } from "react";
import type { Source } from "../../shared/types.ts";

/** Sources are numbered in the order they appear, whatever numbers the passages had inside. */
export function order(text: string, sources: Source[]): Source[] {
  const seen = [...new Set([...text.matchAll(/\[(\d+)\]/g)].map((mark) => Number(mark[1])))];
  return seen.flatMap((n) => sources.find((source) => source.n === n) ?? []);
}

/** Shows an answer: paragraphs, lists, bold words and marks that open the source. Everything else stays plain text. */
export function Answer({ text, sources, open, onOpen }: { text: string; sources: Source[]; open: Source | null; onOpen: (source: Source) => void }) {
  const ordered = order(text, sources);
  const inline = (line: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*|\s*\[\d+\])/g).map((part, i) => {
      const mark = part.match(/^\s*\[(\d+)\]$/);
      if (mark) {
        const at = ordered.findIndex((source) => source.n === Number(mark[1]));
        // While the answer is still being written its sources are not known yet.
        if (at < 0) return null;
        const source = ordered[at]!;
        return <button key={i} className="mark" aria-pressed={open === source} aria-label={`Source ${at + 1}: ${source.name}, ${source.label}`} title={`${source.name}, ${source.label}`} onClick={() => onOpen(source)}>{at + 1}</button>;
      }
      return part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>;
    });

  const blocks: ReactNode[] = [];
  let items: { text: string; numbered: boolean }[] = [];
  const close = () => {
    if (!items.length) return;
    const List = items[0]!.numbered ? "ol" : "ul";
    blocks.push(<List key={blocks.length}>{items.map((item, i) => <li key={i}>{inline(item.text)}</li>)}</List>);
    items = [];
  };
  for (const line of text.split("\n")) {
    const item = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/);
    if (item) {
      items.push({ text: item[2]!, numbered: !item[1] });
      continue;
    }
    close();
    if (line.trim()) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ""))}</p>);
  }
  close();
  return <div className="answer">{blocks}</div>;
}
