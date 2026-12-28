import { join } from "node:path";
import mammoth from "mammoth";
import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import { joinItems } from "../shared/pagetext.ts";
import type { Kind } from "../shared/types.ts";
import type { Page } from "./passages.ts";

export const PDFJS = join(import.meta.dirname, "..", "node_modules", "pdfjs-dist");

/** A file that cannot be used, said so that the person knows what to do. */
export class Unreadable extends Error {}

/** Looks at the content and not only at the name, because names lie. */
export function kindOf(name: string, file: Buffer): Kind {
  if (file.subarray(0, 1024).includes("%PDF-")) return "pdf";
  if (file.subarray(0, 4).equals(Buffer.from("PK\x03\x04")) && file.includes("word/document.xml")) return "docx";
  if (/\.(pdf|docx)$/i.test(name)) throw new Unreadable("This file is damaged or is not what its name says.");
  if (/\.doc$/i.test(name)) throw new Unreadable("Old Word files (.doc) cannot be read. Save it as .docx or PDF first.");
  if (file.subarray(0, 8000).includes(0)) throw new Unreadable("Only PDF, Word (.docx) and text files can be read.");
  return "text";
}

export async function read(kind: Kind, file: Buffer, progress: (part: number) => void): Promise<Page[]> {
  const pages = kind === "pdf" ? await readPdf(file, progress) : [{ number: 1, text: kind === "docx" ? await readDocx(file) : decode(file) }];
  const letters = pages.reduce((sum, page) => sum + (page.text.match(/\p{L}/gu)?.length ?? 0), 0);
  if (!letters) throw new Unreadable(kind === "pdf" ? "This PDF has no text, only pictures. It was probably scanned, and Pagewise cannot read scans." : "There is no text in this file.");
  return pages;
}

async function readPdf(file: Buffer, progress: (part: number) => void): Promise<Page[]> {
  const task = getDocument({
    data: new Uint8Array(file), verbosity: VerbosityLevel.ERRORS, useSystemFonts: false,
    cMapUrl: `${join(PDFJS, "cmaps")}/`, standardFontDataUrl: `${join(PDFJS, "standard_fonts")}/`,
  });
  try {
    const pdf = await task.promise;
    const pages: Page[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      pages.push({ number, text: joinItems(items.filter((item): item is TextItem => "str" in item)).text });
      page.cleanup();
      progress(number / pdf.numPages);
    }
    return pages;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") throw new Unreadable("This PDF is locked with a password. Save a copy without the password first.");
    if (error instanceof Error && /Invalid|Missing|FormatError/.test(error.name)) throw new Unreadable("This PDF is damaged and cannot be opened.");
    throw error;
  } finally {
    await task.destroy();
  }
}

/** Word files become plain text, where headings keep a # so passages can say where they are from. */
async function readDocx(file: Buffer): Promise<string> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: file }, { ignoreEmptyParagraphs: true, convertImage: mammoth.images.imgElement(async () => ({ src: "" })) }));
  } catch {
    throw new Unreadable("This Word file is damaged and cannot be opened.");
  }
  const letters: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
  return html
    .replace(/<h[1-6][^>]*>/g, "\n\n# ").replace(/<li[^>]*>/g, "\n- ").replace(/<\/t[dh]>(?=\s*<t[dh])/g, " | ").replace(/<\/tr>/g, "\n")
    .replace(/<t[dh][^>]*>|<\/t[dh]>/g, "").replace(/(\| |\n|^)<p>/g, "$1").replace(/<\/p>(?= \| )/g, "").replace(/<br[^>]*>/g, "\n")
    .replace(/<\/(p|h[1-6]|table|ul|ol)>/g, "\n\n").replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (all, name: string) => letters[name] ?? all).replace(/\n{3,}/g, "\n\n").trim();
}

function decode(file: Buffer): string {
  if (file[0] === 0xff && file[1] === 0xfe) return new TextDecoder("utf-16le").decode(file);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(file).replace(/\r\n/g, "\n");
  } catch {
    return new TextDecoder("windows-1252").decode(file).replace(/\r\n/g, "\n");
  }
}

/** Names a place in a document without pages: the last heading above it, or how far down it is. */
export function placeNames(text: string): (start: number) => string {
  const headings = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((found) => ({ at: found.index, name: found[1]!.trim() }));
  return (start) => {
    const heading = headings.findLast((one) => one.at <= start);
    if (heading) return heading.name.length > 48 ? `${heading.name.slice(0, 46)}...` : heading.name;
    return `Line ${text.slice(0, start).split("\n").length}`;
  };
}
