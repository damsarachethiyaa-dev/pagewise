/** The part of a pdf.js text item that matters here. */
export interface Item {
  str: string;
  hasEOL: boolean;
}

/**
 * Joins the pieces of a PDF page into one text and remembers where every piece starts.
 * The server uses the text to search, the page uses the starts to mark the same letters. Both must agree on every letter.
 */
export function joinItems(items: Item[]): { text: string; starts: number[] } {
  let text = "";
  const starts = items.map((item) => {
    const start = text.length;
    text += item.str + (item.hasEOL ? "\n" : "");
    return start;
  });
  return { text, starts };
}
