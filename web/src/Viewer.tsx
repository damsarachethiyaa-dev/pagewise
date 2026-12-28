import { ChevronLeft, ChevronRight, X } from "lucide-react";
import * as pdfjs from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { joinItems } from "../../shared/pagetext.ts";
import type { Doc, Source } from "../../shared/types.ts";
import { api } from "./api.ts";

pdfjs.GlobalWorkerOptions.workerSrc = worker;

export interface Place {
  doc: Doc;
  page: number;
  source: Source | null;
}

/** The document itself, opened at the place an answer came from. */
export function Viewer({ place, onPage, onClose }: { place: Place; onPage: (page: number) => void; onClose: () => void }) {
  const { doc, page, source } = place;
  return (
    <aside className="desk" aria-label={`${doc.name}`}>
      <header>
        <strong title={doc.name}>{doc.name}</strong>
        {doc.kind === "pdf" && (
          <div>
            <button className="icon" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={20} /></button>
            <span>{page} of {doc.pages}</span>
            <button className="icon" aria-label="Next page" disabled={page >= doc.pages} onClick={() => onPage(page + 1)}><ChevronRight size={20} /></button>
          </div>
        )}
        <button className="icon" aria-label="Close document" onClick={onClose}><X size={20} /></button>
      </header>
      {doc.kind === "pdf" ? <PdfPage key={doc.id} doc={doc} page={page} source={source} /> : <TextPage key={doc.id} doc={doc} source={source} />}
    </aside>
  );
}

function show(element: Element | null | undefined) {
  element?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  best: boolean;
}

function PdfPage({ doc, page, source }: { doc: Doc; page: number; source: Source | null }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(0);
  const [size, setSize] = useState<[number, number] | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const task = pdfjs.getDocument({ url: `/api/docs/${doc.id}/file`, cMapUrl: "/pdfjs/cmaps/", standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/", iccUrl: "/pdfjs/iccs/" });
    task.promise.then(setPdf, () => setError("This document could not be opened."));
    return () => void task.destroy();
  }, [doc.id]);

  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    watch.observe(holder.current!);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf || width < 50) return;
    let current = true;
    let task: pdfjs.RenderTask | undefined;
    (async () => {
      const sheet = await pdf.getPage(page);
      if (!current) return;
      const scale = width / sheet.getViewport({ scale: 1 }).width;
      const view = sheet.getViewport({ scale });
      const sharp = sheet.getViewport({ scale: scale * Math.min(devicePixelRatio, 3) });
      // Paint beside the visible page and swap when it is finished, so nothing flickers.
      const fresh = document.createElement("canvas");
      [fresh.width, fresh.height] = [Math.round(sharp.width), Math.round(sharp.height)];
      task = sheet.render({ canvas: fresh, viewport: sharp });
      await task.promise;
      const content = await sheet.getTextContent();
      if (!current || !canvas.current) return;
      [canvas.current.width, canvas.current.height] = [fresh.width, fresh.height];
      canvas.current.getContext("2d")!.drawImage(fresh, 0, 0);
      setSize([view.width, view.height]);
      setBoxes(source && source.page === page ? mark(content.items.filter((item): item is TextItem => "str" in item), view, source) : []);
    })().catch((problem: Error) => current && problem.name !== "RenderingCancelledException" && setError("This page could not be shown."));
    return () => {
      current = false;
      task?.cancel();
    };
  }, [pdf, page, width, source]);

  useEffect(() => {
    if (boxes.length) show(holder.current?.querySelector("[data-best]") ?? holder.current?.querySelector(".light"));
    else holder.current?.parentElement?.scrollTo({ top: 0 });
  }, [boxes]);

  return (
    <div className="scroll">
      {error && <p className="desk-error">{error}</p>}
      <div ref={holder} className="sheet" style={size ? { height: size[1] } : { aspectRatio: "210 / 297" }}>
        <canvas ref={canvas} role="img" aria-label={`Page ${page} of ${doc.name}`} />
        {boxes.map(({ best, ...box }, i) => <i key={i} className="light" data-best={best || undefined} style={box} />)}
      </div>
    </div>
  );
}

/** Turns places in the text into places on the paper. */
function mark(items: TextItem[], view: pdfjs.PageViewport, { start, end, best }: Source): Box[] {
  const { starts } = joinItems(items);
  const boxes: Box[] = [];
  items.forEach((item, i) => {
    const length = item.str.length;
    if (!item.str.trim()) return;
    const at = starts[i]!;
    const [a, b, c, d, x, y] = pdfjs.Util.transform(view.transform, item.transform) as [number, number, number, number, number, number];
    const height = Math.hypot(c, d);
    const width = item.width * view.scale;
    const add = (from: number, to: number, isBest: boolean) => {
      const [first, last] = [Math.max(0, from - at), Math.min(length, to - at)];
      // Text that stands upright on the page gets no box: a tilted one would only confuse.
      if (last <= first || Math.abs(b) > Math.abs(a)) return;
      boxes.push({ left: x + (width * first) / length - 1, top: y - height * 0.86, width: (width * (last - first)) / length + 2, height: height * 1.14, best: isBest });
    };
    add(start, end, false);
    for (const [from, to] of best) add(from, to, true);
  });
  return boxes;
}

function TextPage({ doc, source }: { doc: Doc; source: Source | null }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api<{ text: string }>("GET", `docs/${doc.id}/text`).then((found) => setText(found.text), (problem: Error) => setError(problem.message));
  }, [doc.id]);
  useEffect(() => {
    show(sheet.current?.querySelector("mark[data-best]"));
  }, [text, source]);

  const cuts = source ? [...new Set([0, source.start, ...source.best.flat(), source.end, text.length])].sort((a, b) => a - b) : [0, text.length];
  const isBest = (at: number) => !!source?.best.some(([from, to]) => at >= from && at < to);
  let at = 0;
  return (
    <div className="scroll">
      {error && <p className="desk-error">{error}</p>}
      <div ref={sheet} className="sheet text">
        {text.split(/(?<=\n)/).map((line, i) => {
          const from = at;
          at += line.length;
          const heading = line.match(/^#{1,6} /)?.[0].length ?? 0;
          const parts = cuts.slice(0, -1).map((cut, k) => {
            const piece = line.slice(Math.max(cut - from, heading), Math.max(cuts[k + 1]! - from, 0));
            if (!piece) return null;
            return source && cut >= source.start && cut < source.end ? <mark key={k} data-best={isBest(cut) || undefined}>{piece}</mark> : piece;
          });
          return heading ? <h3 key={i}>{parts}</h3> : <span key={i}>{parts}</span>;
        })}
      </div>
    </div>
  );
}
