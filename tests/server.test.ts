import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, describe, it } from "node:test";
import { checkMarks, NOT_FOUND, sourcesOf, wantsSummary } from "../server/answer.ts";
import { bestSentence, cut, sentences, tidy } from "../server/passages.ts";
import { kindOf, placeNames, read } from "../server/read.ts";
import { open, sample } from "./kit.ts";
import { TinyAi } from "./tiny.ts";

describe("reading", () => {
  it("a PDF page by page", async () => {
    const pages = await read("pdf", await sample("lease.pdf"), () => {});
    assert.deepEqual(pages.map((page) => page.number), [1, 2, 3]);
    assert.match(tidy(pages[0]!.text), /The monthly rent is 1,240 euros\./);
    assert.match(tidy(pages[2]!.text), /A lost key costs 65 euros\./);
  });

  it("a Word file with its headings and tables", async () => {
    const [page] = await read("docx", await sample("staff-handbook.docx"), () => {});
    assert.match(page!.text, /^# Holidays$/m);
    assert.match(page!.text, /Hotel \| 110 euros a night \| yes/);
    const place = placeNames(page!.text);
    assert.equal(place(page!.text.indexOf("600 euros")), "Training");
  });

  it("text in old and new encodings", async () => {
    assert.equal((await read("text", Buffer.from("Grüße"), () => {}))[0]!.text, "Grüße");
    assert.equal((await read("text", Buffer.from("Grüße", "latin1"), () => {}))[0]!.text, "Grüße");
    assert.equal((await read("text", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Grüße", "utf16le")]), () => {}))[0]!.text, "Grüße");
  });

  it("and says clearly what it cannot read", async () => {
    assert.throws(() => kindOf("old.doc", Buffer.from([0xd0, 0xcf, 0, 0])), /Save it as \.docx/);
    assert.throws(() => kindOf("photo.png", Buffer.from([137, 80, 78, 71, 0, 0])), /Only PDF, Word/);
    assert.throws(() => kindOf("fake.pdf", Buffer.from("hello")), /damaged/);
    await assert.rejects(read("pdf", Buffer.from("%PDF-1.4 broken"), () => {}), /damaged/);
    await assert.rejects(read("text", Buffer.from(" \n 12"), () => {}), /no text/);
    const empty = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj\ntrailer<</Root 1 0 R>>");
    await assert.rejects(read("pdf", empty, () => {}), /only pictures/);
  });
});

describe("passages", () => {
  it("cover every sentence, keep their place and stay short", async () => {
    for (const page of await read("pdf", await sample("lease.pdf"), () => {})) {
      const passages = cut(page, () => "");
      for (const one of passages) {
        assert.equal(tidy(page.text.slice(one.start, one.end)), one.text);
        assert.ok(one.text.length <= 1400);
      }
      for (const [start, end] of sentences(page.text)) assert.ok(passages.some((one) => one.start <= start && one.end >= end), page.text.slice(start, end));
    }
  });

  it("cut text without any full stop", () => {
    const text = "word ".repeat(2000);
    const passages = cut({ number: 1, text }, () => "");
    assert.ok(passages.length > 8 && passages.every((one) => one.text.length <= 1400));
    assert.equal(passages.at(-1)!.end, text.trimEnd().length);
  });

  it("start anew at every heading", () => {
    const text = "# Pets\n\nDogs are fine.\n\n# Rent\n\nIt is 900 euros.";
    assert.deepEqual(cut({ number: 1, text }, placeNames(text)).map((one) => [one.label, one.text]), [["Pets", "# Pets Dogs are fine."], ["Rent", "# Rent It is 900 euros."]]);
  });

  it("join words that were split at the end of a line", () => assert.equal(tidy("the agree-\nment of 2-\n3 people"), "the agreement of 2- 3 people"));

  it("find the row of a table, not the whole table", () => {
    const text = "Component Decision Why\nWindows Defender Keep Without antivirus it is unsafe\nPrint Spooler Keep, manual start Only runs when you print\nMetric Stock Windows 11 CleanOS target\nIdle RAM after boot\n(GB)\n4-5 1.5-2.5 Task Manager after login, average of three boots\nBackground\nprocesses at idle\n150 under 80 processes counted\nInstall size on disk about 25 under 15 after first boot";
    const [from, to] = bestSentence(text, 0, text.length, "CleanOS targets 1.5-2.5 GB of idle RAM instead of 4-5 GB")!;
    assert.match(text.slice(from, to), /^Idle RAM after boot\n\(GB\)\n4-5 1\.5-2\.5/);
    assert.ok(!text.slice(from, to).includes("Install size"));
  });

  it("find the sentence an answer came from", () => {
    const text = "The rent is 900 euros. A late fee of 25 euros is charged. Pets are allowed.";
    const [from, to] = bestSentence(text, 0, text.length, "You pay 25 euros when you are late")!;
    assert.equal(bestSentence(text, 0, text.length, "Bananas"), undefined);
    assert.equal(text.slice(from, to), "A late fee of 25 euros is charged.");
  });
});

describe("source marks", () => {
  it("are cleaned: every way of writing them, and none that does not exist", () => {
    assert.equal(checkMarks("A [1, 3]. B[2][9]. C [12]. D 【4】", 4), "A. [1] [3] B. [2] C. D [4]");
    assert.equal(checkMarks("Steam needs it, as stated in [2].", 4), "Steam needs it. [2]");
    assert.equal(checkMarks("See the list [draft] and x[0]", 4), "See the list [draft] and x");
  });

  it("move behind the words when they come first", () => {
    assert.equal(checkMarks("[2] The rent is 900 euros.", 4), "The rent is 900 euros. [2]");
    assert.equal(checkMarks("- [1][3] Dogs need consent.\n- [2] Cats do not.", 4), "- Dogs need consent. [1] [3]\n- Cats do not. [2]");
    assert.equal(checkMarks("[1] One thing. [2] Another thing.", 4), "One thing. [1] Another thing. [2]");
    assert.equal(checkMarks("First [1]. Second [2].", 4), "First. [1] Second. [2]");
  });

  it("belong to the sentence before them", () => {
    const text = "The rent is 900 euros. Dogs need consent. The key costs 65 euros.";
    const passage = { id: 1, doc: "d", name: "Lease", page: 1, label: "Page 1", start: 0, end: text.length, text };
    const other = { ...passage, doc: "e" };
    const found = sourcesOf("A dog needs consent. [1] [2] It costs 65 euros. The rent is 900. [1]", [passage, other], () => text);
    assert.equal(found.text, "A dog needs consent. [1] [2] It costs 65 euros. The rent is 900. [3]");
    assert.deepEqual(found.sources.map((one) => [one.doc, ...one.best.map((span) => text.slice(...span))]), [
      ["d", "Dogs need consent."], ["e", "Dogs need consent."], ["d", "The rent is 900 euros.", "The key costs 65 euros."],
    ]);
  });

  it("wishes for a summary are understood, other questions are not", () => {
    for (const yes of ["Summarize this", "please summarise the document", "What is this document about?", "Give me a short summary"]) assert.ok(wantsSummary(yes), yes);
    for (const no of ["What does the summary on page 3 say?", "Summarise the rules about pets and how they differ for dogs", "What is the rent?"]) assert.ok(!wantsSummary(no), no);
  });
});

describe("Pagewise", () => {
  const ai = new TinyAi();
  let app: Awaited<ReturnType<typeof open>>;
  let lease: string;
  let handbook: string;
  before(async () => {
    app = await open(ai);
    [lease, handbook] = [await app.addSample("lease.pdf"), await app.addSample("staff-handbook.docx")];
  });
  after(() => app.close());

  it("answers with the page and the exact sentence", async () => {
    const chat = await app.chat();
    const { message } = await app.ask(chat, "How much does a lost key cost?");
    assert.match(message.text, /A lost key costs 65 euros\. \[\d+\]/);
    const [source] = message.sources;
    assert.equal(source!.doc, lease);
    assert.equal(source!.label, "Page 3");
    const page = app.library.page(source!.doc, source!.page)!;
    assert.equal(tidy(page.slice(...source!.best[0]!)), "A lost key costs 65 euros.");
    assert.deepEqual((await app.see(chat)).messages.map((one) => one.role), ["person", "pagewise"]);
  });

  it("looks only into the chosen documents", async () => {
    const chat = await app.chat([handbook]);
    await app.ask(chat, "How much is the deposit for the apartment?");
    assert.ok(!ai.prompts.at(-1)!.text.includes("Quarry Lane"));
    assert.ok(ai.prompts.at(-1)!.text.includes("staff-handbook.docx"));
    await app.call("PATCH", `chats/${chat}`, { docs: [] });
    await assert.rejects(app.ask(chat, "Anything?"), /Choose at least one document/);
  });

  it("understands a second question through the first", async () => {
    const chat = await app.chat();
    await app.ask(chat, "What is the hotel limit?");
    const { pieces } = await app.ask(chat, "And for meals?");
    assert.deepEqual(pieces[0], { type: "looking", question: "What is the hotel limit? And for meals?" });
    assert.equal(ai.prompts.at(-1)!.history!.length, 1);
  });

  it("shows no sources when nothing was found", async () => {
    ai.next = `${NOT_FOUND} [1]`;
    const { message } = await app.ask(await app.chat(), "Who won the football match?");
    assert.deepEqual([message.text, message.sources], [NOT_FOUND, []]);
  });

  it("summarises by reading everything, with marks that fit the whole document", async () => {
    const { message } = await app.ask(await app.chat([lease]), "Summarise lease.pdf", { summary: lease });
    assert.match(message.text, /^- /);
    assert.equal(message.sources.length, 2);
    const seen = ai.prompts.filter((prompt) => prompt.system.startsWith("You summarise")).map((prompt) => prompt.text).join();
    assert.ok(seen.includes("Quarry Lane") && seen.includes("burst pipe"));
  });

  it("corrects a point of a summary that says something else than its passage, and drops one without a passage", async () => {
    ai.next = "- The advance is 185 euros a year [1]\n- The rent is 1,240 euros [2].\n- Everything is fine";
    const { message } = await app.ask(await app.chat([lease]), "Summarise this");
    assert.equal(message.text, "- It is a month. [1]\n- The rent is 1,240 euros. [2]");
  });

  it("keeps no half answer when somebody presses stop", async () => {
    const chat = await app.chat();
    ai.slow = 30;
    const stop = new AbortController();
    const res = await fetch(`${app.base}/api/chats/${chat}/ask`, { method: "POST", body: JSON.stringify({ question: "What is the rent?" }), signal: stop.signal });
    await res.body!.getReader().read();
    stop.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    ai.slow = 0;
    assert.deepEqual((await app.see(chat)).messages, []);
  });

  it("knows a file it already has, and forgets a removed one completely", async () => {
    assert.equal((await app.add("copy.pdf", await sample("lease.pdf"))).body.known, true);
    const notes = await app.addSample("meeting-notes.md");
    const chat = await app.chat();
    assert.match((await app.ask(chat, "Which greenhouse offer from Glasbau Nord?")).message.text, /2,780/);
    await app.call("DELETE", `docs/${notes}`);
    await app.ask(await app.chat(), "Which greenhouse offer from Glasbau Nord?");
    assert.ok(!ai.prompts.at(-1)!.text.includes("2,780"));
    assert.equal((app.library.sql.prepare("select count(*) n from words where words match 'glasbau'").get() as { n: number }).n, 0);
  });

  it("explains why a file was not taken", async () => {
    assert.deepEqual(await app.add("x.doc", Buffer.from([0xd0, 0])), { status: 422, body: { error: "Old Word files (.doc) cannot be read. Save it as .docx or PDF first." } });
    const { body } = await app.add("broken.pdf", Buffer.from("%PDF-1.4 nothing"));
    await app.library.settled();
    assert.match(app.library.doc(body.id)!.error, /damaged/);
  });

  it("search signs in a question do no harm", async () => {
    for (const question of ['rent" OR "x', "NEAR(rent deposit)", "* ^ : -", "'; drop table docs; --"]) await app.ask(await app.chat(), question);
    assert.ok(app.library.docs().length >= 2);
  });

  it("is closed to other websites", async () => {
    const status = (headers: Record<string, string>) =>
      new Promise<number>((resolve) => request(`${app.base}/api/docs/${lease}/file`, { headers }, (res) => (res.resume(), resolve(res.statusCode!))).end());
    assert.equal(await status({}), 200);
    assert.equal(await status({ host: "evil.example" }), 403);
    assert.equal(await status({ origin: "https://evil.example" }), 403);
  });
});
