import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import type { Engine } from "../shared/types.ts";
import { DOCS, open } from "./kit.ts";
import { TinyAi } from "./tiny.ts";

const pictures = join(import.meta.dirname, "..", "private", "shots");
const file = (name: string) => join(DOCS, name);

/** Clicks through the real page in Chrome. The AI is the tiny stand-in, everything else is real. */
describe("in the browser", { timeout: 60_000, concurrency: 3 }, () => {
  let browser: Browser;
  const problems: string[] = [];
  const apps: Awaited<ReturnType<typeof open>>[] = [];

  async function visit(width = 1440, height = 900, ai = new TinyAi()): Promise<{ page: Page; ai: TinyAi; app: (typeof apps)[number] }> {
    const app = await open(ai);
    apps.push(app);
    const page = await (await browser.newContext({ viewport: { width, height }, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", (error) => problems.push(String(error)));
    page.on("console", (message) => message.type() === "error" && !/status of 4\d\d/.test(message.text()) && problems.push(message.text()));
    page.on("request", (request) => !/^(http:\/\/127\.0\.0\.1|blob:|data:)/.test(request.url()) && problems.push(`asked ${request.url()}`));
    await page.goto(app.base);
    return { page, ai, app };
  }
  const add = async (page: Page, ...names: string[]) => {
    await page.locator('input[type="file"]').setInputFiles(names.map(file));
    for (const name of names) await page.getByRole("checkbox", { name: `Use ${name} for answers`, includeHidden: true }).and(page.locator(":enabled")).waitFor({ state: "attached" });
  };
  const ask = async (page: Page, question: string) => {
    await page.getByLabel("Your question").fill(question);
    await page.keyboard.press("Enter");
    await page.locator(".question", { hasText: question }).waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Stop"]'));
  };
  const shot = async (page: Page, name: string) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(pictures, `${name}.png`) });
  };
  const fits = async (page: Page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "wider than the screen");

  before(async () => {
    mkdirSync(pictures, { recursive: true });
    browser = await chromium.launch({ channel: "chrome" });
  });
  after(async () => {
    await browser.close();
    await Promise.all(apps.map((app) => app.close()));
    assert.deepEqual(problems, [], "no errors on the page, and nothing asked outside this computer");
  });

  it("marks the exact words on the PDF page an answer came from", async () => {
    const { page } = await visit();
    await shot(page, "start");
    await add(page, "lease.pdf", "coffee-machine.pdf");
    await shot(page, "ready");
    await ask(page, "How much does a lost key cost?");
    await page.getByText("3 of 3").waitFor();
    await page.locator(".light[data-best]").first().waitFor();
    // Around the mark there must be the black letters of the sentence, and the mark must be as wide as it.
    const { ink, share } = await page.evaluate(() => {
      const canvas = document.querySelector("canvas")!;
      const mark = document.querySelector<HTMLElement>(".light[data-best]")!;
      const scale = canvas.width / canvas.clientWidth;
      const [x, y, w, h] = [mark.offsetLeft, mark.offsetTop, mark.offsetWidth, mark.offsetHeight].map((n) => Math.round(n * scale)) as [number, number, number, number];
      const { data } = canvas.getContext("2d")!.getImageData(x, y, w, h);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 110) dark++;
      return { ink: dark / (w * h), share: mark.offsetWidth / canvas.clientWidth };
    });
    assert.ok(ink > 0.05 && ink < 0.4, `letters under the mark: ${ink}`);
    assert.ok(share > 0.1 && share < 0.5, `width of the mark: ${share}`);
    await page.getByRole("button", { name: "Copy answer with sources" }).click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /A lost key costs 65 euros\. \[1\]\s+\[1\] lease\.pdf, Page 3/);
    await page.getByRole("button", { name: "Previous page" }).click();
    await page.getByText("2 of 3").waitFor();
    await page.waitForFunction(() => !document.querySelector(".light"));
    await fits(page);
  });

  it("marks the sentence in a Word file, and keeps the chat after a reload", async () => {
    const { page } = await visit();
    await add(page, "staff-handbook.docx");
    await ask(page, "What is the training budget?");
    assert.equal(await page.locator("mark[data-best]").textContent(), "Each person has a training budget of 600 euros a year.");
    await shot(page, "word");
    await page.reload();
    await page.getByRole("button", { name: "What is the training budget?", exact: true }).click();
    await page.getByRole("button", { name: /Source 1: staff-handbook\.docx, Training/ }).click();
    await page.locator("mark[data-best]").waitFor();
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByRole("heading", { name: "Ask about staff-handbook.docx" }).waitFor();
    await page.getByRole("button", { name: "Remove chat What is the training budget?" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "What is the training budget?", exact: true }).waitFor({ state: "detached" });
  });

  it("uses only ticked documents, summarises, and removes one", async () => {
    const { page, ai } = await visit();
    await add(page, "lease.pdf", "meeting-notes.md");
    await page.getByRole("checkbox", { name: /lease\.pdf/ }).uncheck();
    await page.getByText("Looks into 1 of 2 documents").waitFor();
    await ask(page, "What does the greenhouse cost?");
    assert.ok(!ai.prompts.at(-1)!.text.includes("lease.pdf"));
    await page.getByRole("button", { name: "New chat" }).click();
    await page.getByRole("button", { name: "Summarise lease.pdf" }).click();
    await page.locator(".answer li").nth(1).waitFor();
    await page.getByRole("button", { name: "Remove meeting-notes.md" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("checkbox", { name: /meeting-notes/ }).waitFor({ state: "detached" });
  });

  it("stops an answer and says what is wrong with a file", async () => {
    const { page, ai } = await visit();
    await page.locator('input[type="file"]').setInputFiles([{ name: "photo.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") }]);
    await page.getByText("photo.pdf: This file is damaged").waitFor();
    await add(page, "lease.pdf");
    ai.slow = 80;
    await page.getByLabel("Your question").fill("What is the rent?");
    await page.keyboard.press("Enter");
    await page.locator(".answer").waitFor();
    await page.getByRole("button", { name: "Stop" }).click();
    ai.slow = 0;
    await page.getByRole("button", { name: "Ask", exact: true }).waitFor();
    await ask(page, "How big is the apartment?");
    assert.equal(await page.locator(".question").count(), 1, "the stopped question is gone");
  });

  it("offers the download first, and shows how far it is", async () => {
    class Waiting extends TinyAi {
      override engine: Engine = { state: "missing", bytes: 3_136_430_848 };
      override async download() {
        this.engine = { state: "downloading", done: 1_200_000_000, bytes: 3_136_430_848 };
        this.onChange();
        await new Promise((resolve) => setTimeout(resolve, 600));
        this.engine = { state: "ready", name: "tiny", device: "test" };
        this.onChange();
      }
    }
    const { page } = await visit(1440, 900, new Waiting());
    await shot(page, "download");
    await page.getByRole("button", { name: "Download 3.1 GB" }).click();
    await page.getByText("1.2 GB of 3.1 GB").waitFor();
    await page.getByText("Which document shall we read?").waitFor();
  });

  it("works on a phone", async () => {
    const { page } = await visit(390, 844);
    await add(page, "lease.pdf");
    await ask(page, "How much does a lost key cost?");
    await fits(page);
    await shot(page, "phone");
    await page.getByRole("button", { name: /^Source 1/ }).click();
    await page.locator(".light[data-best]").first().waitFor();
    await shot(page, "phone-page");
    await page.getByRole("button", { name: "Close document" }).click();
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("button", { name: "Close menu" }).waitFor();
    await shot(page, "phone-menu");
  });
});
