/**
 * Asks the real models questions with known answers and counts how many are right. Needs the models (start Pagewise once).
 * node tests/measure.ts [another document to make the search harder]
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { NOT_FOUND } from "../server/answer.ts";
import { LocalAi } from "../server/ai.ts";
import { open } from "./kit.ts";

/** The question, what must be in the answer, and the place it must point to. No place means the documents do not say it. */
type Case = [question: string, answer: RegExp, place: string] | [question: string];

const TALKS: Case[][] = [
  [["How much is the monthly rent?", /1,?240/, "Page 1"], ["And when is it due?", /third working day/i, "Page 1"], ["By how much can it go up?", /3\s?(percent|%)/i, "Page 1"]],
  [["How much notice do I have to give to move out after the fixed term?", /three|3/i, "Page 3"]],
  [["Can I keep a dog in the apartment?", /consent/i, "Page 2"], ["What about a cat?", /allowed|one cat|yes/i, "Page 2"]],
  [["Until when do I get the deposit back?", /six weeks|6 weeks/i, "Page 1"]],
  [["Can I put my flat on Airbnb?", /not allowed|no\b|cannot/i, "Page 2"]],
  [["What does it cost when I lose a key?", /65/, "Page 3"], ["How many keys are there in total?", /five|5/i, "Page 3"]],
  [["Who pays for a small repair of 70 euros in the apartment?", /tenant/i, "Page 2"]],
  [["How fast must a broken heating be repaired by the landlord?", /48/, "Page 2"]],
  [["May I grill on the balcony?", /electric/i, "Page 2"]],
  [["How big is the water tank of the coffee machine?", /1\.8/, "Page 1"]],
  [["What does error E3 mean?", /pump|water/i, "Page 2"], ["How do I fix it?", /tank/i, "Page 2"]],
  [["Can I descale the machine with vinegar?", /no|not|damage/i, "Page 2"], ["What should I use then?", /BD-?20/i, "Page 2"]],
  [["How much coffee do I need for two cups?", /18/, "Page 1"]],
  [["How long is the coffee machine under warranty?", /36/, "Page 3"]],
  [["At what temperature is the milk ready?", /65/, "Page 2"]],
  [["How many days of holiday do employees get?", /27/, "Holidays"], ["Does that change after some years?", /30/, "Holidays"]],
  [["What is the maximum price for a hotel on a business trip?", /110/, "Expenses"]],
  [["Who has to approve an expensive course?", /Petra Lindqvist/, "Training"]],
  [["From which day on do I need a doctor's note?", /fourth|4/i, "Sick days"]],
  [["How much discount do bookshop staff get on books?", /35/, "Discounts"]],
  [["How long is the notice period in the first six months at the bookshop?", /two weeks|2 weeks/i, "Leaving"]],
  [["Which greenhouse offer did the garden club choose, and for how much?", /2,?780/, "New greenhouse"], ["Who voted against it and why?", /Dev/, "New greenhouse"]],
  [["When is the autumn market?", /17 October/i, "Autumn market"]],
  [["How much money does the garden club have?", /4,?935/, "Money"]],
  [["Wie hoch ist die Kaution für die Wohnung?", /2[.,]?480/, "Page 1"]],
  // Nothing in the documents answers these, although some come close.
  [["What is the phone number of the landlord?"]],
  [["Does the apartment have a parking space?"]],
  [["How much does the Brevia 400 cost?"]],
  [["What is the salary of a shop manager?"]],
  [["What was the weather like at the garden club meeting?"]],
  [["What is the capital of France?"]],
  [["Is there a dishwasher in the kitchen of the apartment?"]],
];

/** Written after the instructions for the model were finished, to see whether they also work for questions they were not made with. */
const FRESH: Case[][] = [
  [["How many square metres does the flat have?", /84/, "Page 1"]],
  [["When does the landlord have to settle the heating costs?", /30 June/i, "Page 1"]],
  [["What happens if I pay the rent two weeks late?", /25/, "Page 1"]],
  [["Is it OK to drill holes in the bathroom?", /not|no\b/i, "Page 2"]],
  [["Can the landlord come in whenever they want?", /24/, "Page 3"]],
  [["I got a job in another city 200 km away. Can I leave the apartment early?", /two months|2 months/i, "Page 3"]],
  [["My espresso runs through in 10 seconds. What should I change?", /finer/i, "Page 1"]],
  [["How often must I remove limescale?", /two months|2 months/i, "Page 2"]],
  [["Is the brewing group dishwasher safe?", /not|no\b/i, "Page 2"]],
  [["The red light does not go off. What now?", /20/, "Page 2"]],
  [["How hot does the steam nozzle get?", /130/, "Page 3"]],
  [["I work in the bookshop. Can I take two weeks off in December?", /two days|2 days/i, "Holidays"]],
  [["How much do I get per kilometre with my own car?", /0\.38/, "Expenses"]],
  [["Is overtime paid at the bookshop?", /not|no\b/i, "Working time"]],
  [["How much is the yearly garden club fee for students?", /18/, "Money"]],
  [["Who lived in the apartment before?"]],
  [["What colour is the coffee machine?"]],
  [["How many books were sold last year?"]],
  [["What is Hugo's email address?"]],
];

const ai = new LocalAi(join(process.env.PAGEWISE_HOME ?? join(homedir(), ".pagewise"), "models"));
await ai.start();
if (ai.engine.state !== "ready") throw new Error(`The AI is ${ai.engine.state}`);
const app = await open(ai);
let began = performance.now();
for (const name of ["lease.pdf", "coffee-machine.pdf", "staff-handbook.docx", "meeting-notes.md"]) await app.addSample(name);
for (const path of process.argv.slice(2)) await app.add(basename(path), await readFile(path));
await app.library.settled();
const { n } = app.library.sql.prepare("select count(*) n from passages").get() as { n: number };
console.log(`${ai.engine.name} on ${ai.engine.device}. Read ${n} passages in ${((performance.now() - began) / 1000).toFixed(1)} s.\n`);

const waits: number[] = [];
async function round(name: string, talks: Case[][]) {
  let [asked, right, placed, places, unknown, honest] = [0, 0, 0, 0, 0, 0];
  for (const talk of talks) {
    const chat = await app.chat();
    for (const [question, answer, place] of talk) {
      began = performance.now();
      const { message } = await app.ask(chat, question);
      waits.push(performance.now() - began);
      const plain = message.text.replace(/\s*\[\d+\]/g, "");
      const good = place ? message.text !== NOT_FOUND && answer!.test(plain) : message.text === NOT_FOUND;
      const found = !place || message.sources.some((source) => source.label === place);
      asked++;
      if (good) right++;
      if (place) places++;
      else unknown++;
      if (place && found) placed++;
      if (!place && good) honest++;
      if (!good || !found) console.log(`${good ? "place" : "WRONG"}  ${question}\n       ${plain.replace(/\n/g, " ")}\n       ${message.sources.map((one) => `${one.name}, ${one.label}`).join("; ") || "no source"}\n`);
    }
  }
  console.log(`${name}: ${right} of ${asked} right, ${placed} of ${places} point to the right place, ${honest} of ${unknown} without an answer say so\n`);
}
await round("Known questions", TALKS);
await round("Fresh questions", FRESH);
waits.sort((a, b) => a - b);
console.log(`Full answer: ${(waits[waits.length >> 1]! / 1000).toFixed(1)} s in the middle, ${(waits.at(-1)! / 1000).toFixed(1)} s at most`);
await app.close();
await ai.stop();
