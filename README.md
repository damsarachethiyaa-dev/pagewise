# Pagewise

Ask your documents questions, and see the exact sentence behind every answer. The AI runs on your own computer, so your documents never leave it.

![A question about a lease, with the page beside the answer](docs/answer.png)
![A summary of the same lease](docs/summary.png)

The documents in the pictures are invented. The answers are real ones, written by the model on a laptop.

## What it does

- Reads PDF, Word (.docx) and text files
- Answers in a few sentences. Every statement has a number that opens the page and marks the sentences it rests on
- Says "I could not find this in your documents" instead of guessing
- Understands follow-up questions like "and when is it due?"
- Summarises a whole document, and checks every point against its source before it shows it
- Asks one document, some of them, or all at once
- No account, no key, no costs

## Download for Windows

1. Download [Pagewise-Windows.zip](https://github.com/damsarachethiyaa-dev/pagewise/releases/latest/download/Pagewise-Windows.zip) and unpack it.
2. Double-click **Start Pagewise**. The first time it offers to download the two AI models (3.1 GB).

Nothing else has to be installed. There are invented documents to try in the folder. Windows may warn about a file from the internet: **More info → Run anyway**.

## Run it from the code

Needs [Node.js 26](https://nodejs.org), about 4 GB of free space and 8 GB of memory. I use and test it with an RTX 5060 (8 GB). Without a graphics card it falls back to the processor, which I have not tested and which will be slow.

```
git clone https://github.com/damsarachethiyaa-dev/pagewise.git
cd pagewise
npm install
npm run build
npm start
```

Open http://localhost:4700. The first time it offers to download the two AI models (3.1 GB). There are invented documents to try in `tests/docs`.

## How good is it?

`npm run measure` asks the real models 59 questions about four documents with known answers. A long licence text lies between them to make the search harder.

| | Right | Points to the right place | Says so when there is no answer |
| --- | --- | --- | --- |
| 40 questions used while building it | 40 | 32 of 33 | 7 of 7 |
| 19 fresh questions, written afterwards | 17 | 15 of 15 | 3 of 4 |

Half of the answers were complete within 0.6 seconds, the slowest took 1.2 seconds (RTX 5060 laptop). The two mistakes: it gave the normal club fee instead of the one for students, and it named the current tenants when asked who lived there before.

These are small, clean documents. Expect more mistakes with long and complicated ones, and look at the marked sentence when it matters. That is what it is for.

## How it works

1. **Reading.** A document is cut into passages of a few sentences. Each one remembers its page and its exact letters.
2. **Finding.** Two searches run side by side: one by meaning, with a small embedding model, and one by exact words, with SQLite's full text search. Meaning finds "notice period" where the text says "end the lease". Exact words find names, codes and numbers. The two lists are joined.
3. **Answering.** The ten best passages go to the language model with the rule to use nothing else and to name its passages. Numbers of passages that do not exist are thrown away.
4. **Marking.** For each statement Pagewise looks up which sentences of the passage say the same, and marks them on the page.
5. **Summaries** read everything, part by part. A small model easily turns "185 euros a month" into "a year" when it shortens a long text. So each point goes back to the model once more, next to only the few sentences it rests on. This found all twelve wrong statements in my trials and put eleven right.

The models are [Qwen3 4B](https://huggingface.co/Qwen/Qwen3-4B-GGUF) for writing and [Qwen3 Embedding 0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF) for finding (both Apache 2.0). They run through [node-llama-cpp](https://node-llama-cpp.withcat.ai).

| Part | What it is |
| --- | --- |
| `server` | TypeScript on Node with SQLite: reading, search, answers |
| `web` | The page, in React, with pdf.js |
| `shared` | What both need, such as the way a page becomes text |
| `tests` | `npm test` for the server, `npm run test:ui` clicks through the page in Chrome, both with a tiny stand-in for the AI |

## Private, in detail

- Pagewise only listens on your own computer. Other websites cannot ask it anything, even if they try to borrow its address.
- The only thing it ever fetches from the internet is the two models, once. Their checksums are checked.
- Documents, chats and models are in the folder `.pagewise` in your home folder. Delete it and everything is gone.

## Limits

- It cannot read scans, because they are pictures without text.
- Facts inside PDF tables are harder for it than normal text, and it gets them wrong more often.
- It cannot see charts and images inside documents.
- It answers from ten passages at a time. For "list every..." questions over a long document it will miss some.
- It is made for one person on one computer.

## Settings

| Variable | Meaning |
| --- | --- |
| `PORT`, `HOST` | Where it listens. Default `4700` on `127.0.0.1` |
| `PAGEWISE_HOME` | The folder for documents, chats and models |
| `PAGEWISE_MODEL` | Another Qwen3 model in GGUF format, for example a larger one |

## Licence

[MIT](LICENSE). Made by Chethiya Rathnasekara. Typeface: [Figtree](https://github.com/erikdkennedy/figtree) (SIL Open Font License).
