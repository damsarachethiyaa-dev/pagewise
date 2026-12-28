import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Doc, Kind, Message, Chat, ChatInfo } from "../shared/types.ts";
import type { Ai } from "./ai.ts";
import { cut, words, type Passage } from "./passages.ts";
import { kindOf, placeNames, read, Unreadable } from "./read.ts";

export interface Found extends Passage {
  id: number;
  doc: string;
  name: string;
}

/** Documents, their passages and the chats, all in one folder on this computer. */
export class Library {
  readonly sql: DatabaseSync;
  onChange = () => {};
  #files: string;
  #ai: Ai;
  #progress = new Map<string, number>();
  #vectors: { ids: Int32Array; docs: string[]; matrix: Float32Array; size: number } | undefined;
  #reading: Promise<unknown> = Promise.resolve();

  constructor(folder: string, ai: Ai) {
    this.#ai = ai;
    this.#files = join(folder, "files");
    mkdirSync(this.#files, { recursive: true });
    this.sql = new DatabaseSync(join(folder, "pagewise.db"));
    this.sql.exec(`
      pragma journal_mode = wal; pragma foreign_keys = on;
      create table if not exists docs (
        id text primary key, name text not null, kind text not null, size integer not null, pages integer not null default 0,
        state text not null, error text not null default '', added integer not null
      ) strict;
      create table if not exists pages (doc text not null references docs on delete cascade, number integer not null, text text not null, primary key (doc, number)) strict;
      create table if not exists passages (
        id integer primary key, doc text not null references docs on delete cascade, page integer not null,
        start integer not null, "end" integer not null, label text not null, text text not null, vector blob not null
      ) strict;
      create index if not exists passages_doc on passages (doc);
      create virtual table if not exists words using fts5 (text, content='passages', content_rowid='id', tokenize='porter unicode61');
      create trigger if not exists words_in after insert on passages begin insert into words (rowid, text) values (new.id, new.text); end;
      create trigger if not exists words_out after delete on passages begin insert into words (words, rowid, text) values ('delete', old.id, old.text); end;
      create table if not exists chats (id text primary key, title text not null, docs text, changed integer not null) strict;
      create table if not exists messages (
        id integer primary key, chat text not null references chats on delete cascade, role text not null, text text not null, sources text not null default '[]'
      ) strict;
    `);
  }

  docs(): Doc[] {
    return (this.sql.prepare("select id, name, kind, size, pages, state, error from docs order by added, rowid").all() as unknown as Doc[]).map((doc) => ({ ...doc, progress: this.#progress.get(doc.id) ?? 0 }));
  }
  doc = (id: string) => this.docs().find((doc) => doc.id === id);
  file = (id: string) => join(this.#files, id);
  page = (doc: string, number: number) => (this.sql.prepare("select text from pages where doc = ? and number = ?").get(doc, number) as { text: string } | undefined)?.text;

  /** Adds a file. The same file twice is still one document. */
  async add(name: string, file: Buffer): Promise<{ id: string; known: boolean }> {
    const id = createHash("sha256").update(file).digest("hex").slice(0, 32);
    const old = this.doc(id);
    if (old && old.state !== "failed") return { id, known: true };
    const kind = kindOf(name, file);
    await writeFile(this.file(id), file);
    this.sql.prepare("insert into docs (id, name, kind, size, state, added) values (?, ?, ?, ?, 'reading', ?) on conflict (id) do update set state = 'reading', error = '', name = excluded.name").run(id, name, kind, file.length, Date.now());
    this.#take(id, kind);
    this.onChange();
    return { id, known: false };
  }

  /** Reads what was not finished when Pagewise was closed. */
  resume() {
    for (const doc of this.docs()) if (doc.state === "reading") this.#take(doc.id, doc.kind);
  }

  #take(id: string, kind: Kind) {
    this.#reading = this.#reading.then(() => this.#read(id, kind));
  }
  settled = () => this.#reading;

  async #read(id: string, kind: Kind) {
    let shown = 0;
    const progress = (part: number) => {
      this.#progress.set(id, part);
      if (Date.now() - shown < 250) return;
      shown = Date.now();
      this.onChange();
    };
    try {
      if (!this.doc(id)) return;
      const pages = await read(kind, await readFile(this.file(id)), (part) => progress(part * 0.2));
      const passages = pages.flatMap((page) => cut(page, kind === "pdf" ? () => `Page ${page.number}` : placeNames(page.text)));
      const vectors = await this.#ai.embed(passages.map((one) => one.text), "passage", (done) => progress(0.2 + (0.8 * done) / passages.length));
      if (!this.doc(id)) return;
      this.#together(() => {
        this.sql.prepare("delete from passages where doc = ?").run(id);
        this.sql.prepare("delete from pages where doc = ?").run(id);
        const page = this.sql.prepare("insert into pages values (?, ?, ?)");
        for (const one of pages) page.run(id, one.number, one.text);
        const passage = this.sql.prepare(`insert into passages (doc, page, start, "end", label, text, vector) values (?, ?, ?, ?, ?, ?, ?)`);
        passages.forEach((one, i) => passage.run(id, one.page, one.start, one.end, one.label, one.text, new Uint8Array(vectors[i]!.buffer)));
        this.sql.prepare("update docs set state = 'ready', pages = ? where id = ?").run(pages.length, id);
      });
      this.#vectors = undefined;
    } catch (error) {
      if (!(error instanceof Unreadable)) console.error(error);
      this.sql.prepare("update docs set state = 'failed', error = ? where id = ?").run(error instanceof Unreadable ? error.message : "Something went wrong while reading this file.", id);
    }
    this.#progress.delete(id);
    this.onChange();
  }

  remove(id: string) {
    this.sql.prepare("delete from docs where id = ?").run(id);
    rmSync(this.file(id), { force: true });
    this.#vectors = undefined;
    this.onChange();
  }

  #together(work: () => void) {
    this.sql.exec("begin immediate");
    try {
      work();
      this.sql.exec("commit");
    } catch (error) {
      this.sql.exec("rollback");
      throw error;
    }
  }

  #matrix() {
    if (this.#vectors) return this.#vectors;
    const rows = this.sql.prepare("select id, doc, vector from passages order by id").all() as { id: number; doc: string; vector: Uint8Array }[];
    const size = (rows[0]?.vector.byteLength ?? 0) / 4;
    const matrix = new Float32Array(rows.length * size);
    rows.forEach((row, i) => matrix.set(new Float32Array(row.vector.slice().buffer), i * size));
    return (this.#vectors = { ids: Int32Array.from(rows, (row) => row.id), docs: rows.map((row) => row.doc), matrix, size });
  }

  /**
   * Finds passages in two ways and joins the two lists. Meaning finds "notice period" when the text says "end the contract",
   * exact words find names, codes and numbers that all mean the same to a model.
   */
  async search(question: string, docs: string[] | null, most = 10): Promise<Found[]> {
    const [wanted] = await this.#ai.embed([question], "question");
    const { ids, docs: owners, matrix, size } = this.#matrix();
    const allowed = docs && new Set(docs);
    const near: { id: number; score: number }[] = [];
    for (let i = 0; i < ids.length; i++) {
      if (allowed && !allowed.has(owners[i]!)) continue;
      let score = 0;
      for (let k = 0; k < size; k++) score += matrix[i * size + k]! * wanted![k]!;
      near.push({ id: ids[i]!, score });
    }
    near.sort((a, b) => b.score - a.score);
    const terms = [...new Set(words(question))].map((word) => `"${word}"`).join(" or ").replaceAll(" or ", " OR ");
    const exact = !terms ? [] : (this.sql.prepare(
      `select p.id from words join passages p on p.id = words.rowid where words match ? and (? is null or p.doc in (select value from json_each(?))) order by bm25(words) limit 40`,
    ).all(terms, docs && 1, JSON.stringify(docs ?? [])) as { id: number }[]);
    const score = new Map<number, number>();
    for (const list of [near.slice(0, 40), exact]) list.forEach(({ id }, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (30 + rank)));
    const best = [...score].sort((a, b) => b[1] - a[1]).slice(0, most).map(([id]) => id);
    return this.#passages("p.id in (select value from json_each(?))", JSON.stringify(best)).sort((a, b) => best.indexOf(a.id) - best.indexOf(b.id));
  }

  #passages = (where: string, value: string) =>
    this.sql.prepare(`select p.id, p.doc, d.name, p.page, p.start, p."end", p.label, p.text from passages p join docs d on d.id = p.doc where ${where} order by p.id`).all(value) as unknown as Found[];
  passagesOf = (doc: string) => this.#passages("p.doc = ?", doc);

  chats = () => this.sql.prepare("select id, title from chats order by changed desc").all() as unknown as ChatInfo[];
  chat(id: string): Chat | undefined {
    const chat = this.sql.prepare("select id, title, docs from chats where id = ?").get(id) as { id: string; title: string; docs: string | null } | undefined;
    if (!chat) return;
    const messages = (this.sql.prepare("select id, role, text, sources from messages where chat = ? order by id").all(id) as unknown as (Omit<Message, "sources"> & { sources: string })[]);
    return { ...chat, docs: chat.docs && JSON.parse(chat.docs), messages: messages.map((one) => ({ ...one, sources: JSON.parse(one.sources) })) };
  }
  startChat(docs: string[] | null): string {
    const id = crypto.randomUUID();
    this.sql.prepare("insert into chats values (?, '', ?, ?)").run(id, docs && JSON.stringify(docs), Date.now());
    return id;
  }
  setDocs = (id: string, docs: string[] | null) => this.sql.prepare("update chats set docs = ? where id = ?").run(docs && JSON.stringify(docs), id);
  removeChat(id: string) {
    this.sql.prepare("delete from chats where id = ?").run(id);
    this.onChange();
  }
  /** Saves a question together with its answer, so a chat never holds one without the other. */
  save(chat: string, question: string, answer: string, sources: Message["sources"]): { message: Message; title: string } {
    let id = 0;
    this.#together(() => {
      const add = this.sql.prepare("insert into messages (chat, role, text, sources) values (?, ?, ?, ?)");
      add.run(chat, "person", question, "[]");
      id = Number(add.run(chat, "pagewise", answer, JSON.stringify(sources)).lastInsertRowid);
      this.sql.prepare("update chats set changed = ?, title = case title when '' then ? else title end where id = ?").run(Date.now(), question.length > 60 ? `${question.slice(0, 58).trimEnd()}...` : question, chat);
    });
    this.onChange();
    return { message: { id, role: "pagewise", text: answer, sources }, title: this.chat(chat)!.title };
  }

  close() {
    this.sql.close();
  }
}
