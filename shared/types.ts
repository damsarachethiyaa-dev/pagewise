/** Everything the server and the page say to each other. */

export type Kind = "pdf" | "docx" | "text";

export interface Doc {
  id: string;
  name: string;
  kind: Kind;
  size: number;
  pages: number;
  state: "reading" | "ready" | "failed";
  /** From 0 to 1 while it is being read. */
  progress: number;
  error: string;
}

/** A place in a document that an answer rests on. Offsets count letters in the text of that page. */
export interface Source {
  n: number;
  doc: string;
  name: string;
  page: number;
  /** "Page 4", or the heading above it in a document without pages. */
  label: string;
  start: number;
  end: number;
  /** The sentences inside that say what the answer says. */
  best: [number, number][];
}

export interface Message {
  id: number;
  role: "person" | "pagewise";
  text: string;
  sources: Source[];
}

export interface ChatInfo {
  id: string;
  title: string;
}

export interface Chat extends ChatInfo {
  /** The documents it may use. Null means all of them. */
  docs: string[] | null;
  messages: Message[];
}

export type Engine =
  | { state: "missing"; bytes: number }
  | { state: "downloading"; done: number; bytes: number }
  | { state: "starting" }
  | { state: "ready"; name: string; device: string }
  | { state: "failed"; error: string };

export interface State {
  engine: Engine;
  docs: Doc[];
  chats: ChatInfo[];
}

/** What arrives while an answer is being written, one line of JSON each. */
export type Piece =
  | { type: "looking"; question: string }
  | { type: "text"; text: string }
  | { type: "progress"; done: number; of: number }
  | { type: "done"; message: Message; title: string }
  | { type: "error"; error: string };
