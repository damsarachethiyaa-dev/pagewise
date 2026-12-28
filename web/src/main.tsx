import "@fontsource-variable/instrument-sans/index.css";
import "@fontsource-variable/literata/index.css";
import "./style.css";
import { ArrowUp, Check, Copy, FileText, Menu, Plus, Square, Trash2, Upload, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Chat, Doc, Engine, Message, Source, State } from "../../shared/types.ts";
import { Answer, order } from "./Answer.tsx";
import { api, ask, upload } from "./api.ts";
import type { Place } from "./Viewer.tsx";

// The PDF reader is larger than everything else together, so it only loads when a page is opened.
const Viewer = lazy(() => import("./Viewer.tsx").then(({ Viewer }) => ({ default: Viewer })));

const NEW: Chat = { id: "", title: "", docs: null, messages: [] };
const FILES = ".pdf,.docx,.txt,.md,.csv,.log";
const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

interface Writing {
  question: string;
  looking: string;
  text: string;
  part: [number, number] | null;
}

function App() {
  const [state, setState] = useState<State | null>(null);
  const [lost, setLost] = useState(false);
  const [chat, setChat] = useState<Chat>(NEW);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [rail, setRail] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const events = new EventSource("/api/events");
    events.onmessage = (event) => {
      setState(JSON.parse(event.data) as State);
      setLost(false);
    };
    events.onerror = () => setLost(true);
    return () => events.close();
  }, []);

  const docs = state?.docs ?? [];
  const ready = docs.filter((doc) => doc.state === "ready");
  const used = ready.filter((doc) => !chat.docs || chat.docs.includes(doc.id));

  useEffect(() => {
    if (place && state && !state.docs.some((doc) => doc.id === place.doc.id)) setPlace(null);
  }, [state, place]);

  const leave = () => {
    stop.current?.abort();
    setWriting(null);
    setError("");
    setRail(false);
  };
  const start = () => {
    leave();
    setChat(NEW);
  };
  const openChat = async (id: string) => {
    leave();
    try {
      setChat(await api<Chat>("GET", `chats/${id}`));
      requestAnimationFrame(() => end.current?.scrollIntoView({ block: "end" }));
    } catch (problem) {
      setError((problem as Error).message);
    }
  };
  const removeChat = async (id: string) => {
    await api("DELETE", `chats/${id}`).catch((problem: Error) => setError(problem.message));
    if (id === chat.id) start();
  };

  const add = useCallback(async (files: Iterable<File>) => {
    setError("");
    const problems: string[] = [];
    for (const file of files) {
      try {
        await upload(file);
      } catch (problem) {
        problems.push(`${file.name}: ${(problem as Error).message}`);
      }
    }
    setError(problems.join(" "));
  }, []);

  const use = (id: string) => {
    const now = chat.docs ?? docs.map((doc) => doc.id);
    const next = now.includes(id) ? now.filter((one) => one !== id) : [...now, id];
    const all = docs.every((doc) => next.includes(doc.id)) ? null : next;
    setChat({ ...chat, docs: all });
    if (chat.id) api("PATCH", `chats/${chat.id}`, { docs: all }).catch((problem: Error) => setError(problem.message));
  };

  const see = (source: Source) => {
    const doc = docs.find((one) => one.id === source.doc);
    if (doc) setPlace({ doc, page: source.page, source });
    else setError(`${source.name} was removed from Pagewise.`);
  };

  const send = async (question: string, summary?: string) => {
    if (writing) return;
    setError("");
    const mine = new AbortController();
    stop.current = mine;
    setWriting({ question, looking: "", text: "", part: null });
    requestAnimationFrame(() => end.current?.scrollIntoView({ block: "end", behavior: "smooth" }));
    try {
      let { id } = chat;
      if (!id) {
        ({ id } = await api<{ id: string }>("POST", "chats", { docs: chat.docs }));
        if (mine.signal.aborted) return;
        setChat((old) => ({ ...old, id }));
      }
      await ask(id, { question, summary }, mine.signal, (piece) => {
        if (mine.signal.aborted) return;
        if (piece.type === "looking") setWriting((old) => old && { ...old, looking: piece.question });
        if (piece.type === "text") setWriting((old) => old && { ...old, text: old.text + piece.text });
        if (piece.type === "progress") setWriting((old) => old && { ...old, part: [piece.done, piece.of] });
        if (piece.type === "error") setError(piece.error);
        if (piece.type === "done") {
          // In the same step, or the question would stand there twice for a moment.
          setWriting(null);
          setChat((old) => ({ ...old, title: piece.title, messages: [...old.messages, { id: -piece.message.id, role: "person", text: question, sources: [] }, piece.message] }));
          const [first] = order(piece.message.text, piece.message.sources);
          // On a wide screen the page lies beside the answer. On a small one it would cover it.
          if (first && matchMedia("(min-width: 1100px)").matches) see(first);
        }
      });
    } catch (problem) {
      if (!mine.signal.aborted) setError((problem as Error).message);
    }
    if (stop.current === mine) setWriting(null);
  };

  // Follow the text while it grows, but only for somebody who is already at the end.
  useEffect(() => {
    const scroller = end.current?.closest(".talk");
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 160) end.current!.scrollIntoView({ block: "end" });
  }, [writing?.text, chat.messages.length]);

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void add([...event.dataTransfer.files]);
  };

  if (!state) return lost ? <main className="setup"><h1>Pagewise</h1><p>Pagewise is not running. Start it again on this computer.</p></main> : null;
  if (state.engine.state !== "ready") return <Setup engine={state.engine} />;
  return (
    <div className="app" data-desk={!!place || undefined} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={(event) => event.relatedTarget === null && setDragging(false)} onDrop={drop}>
      <nav className="rail" data-open={rail || undefined}>
        <header><h1>Pagewise</h1><button className="icon only-small" aria-label="Close menu" onClick={() => setRail(false)}><X size={20} /></button></header>
        <section>
          <h2>Documents</h2>
          <ul>{docs.map((doc) => <DocRow key={doc.id} doc={doc} used={!chat.docs || chat.docs.includes(doc.id)} onUse={() => use(doc.id)} onOpen={() => { setPlace({ doc, page: 1, source: null }); setRail(false); }} onRemove={() => api("DELETE", `docs/${doc.id}`).catch((problem: Error) => setError(problem.message))} />)}</ul>
          <button className="wide" onClick={() => picker.current!.click()}><Plus size={18} />Add documents</button>
          <input ref={picker} type="file" multiple accept={FILES} hidden onChange={(event) => { void add([...event.target.files!]); event.target.value = ""; }} />
        </section>
        <section>
          <h2>Chats</h2>
          <ul>{state.chats.map((one) => (
            <li key={one.id} className="chat-row"><button className="name" aria-current={one.id === chat.id || undefined} onClick={() => openChat(one.id)}>{one.title}</button><Remove what={`chat ${one.title}`} onRemove={() => removeChat(one.id)} /></li>
          ))}</ul>
          {(chat.messages.length > 0 || state.chats.length === 0) && <button className="wide" disabled={!chat.messages.length} onClick={start}><Plus size={18} />New chat</button>}
        </section>
        <footer>Everything stays on this computer. {state.engine.name.replace(/-Q\d.*/, "")} runs on your {state.engine.device === "processor" ? "processor" : state.engine.device.replace(/^NVIDIA GeForce |^AMD Radeon | Laptop GPU$/g, "")}.</footer>
      </nav>

      <main className="talk">
        <button className="icon only-small menu" aria-label="Open menu" onClick={() => setRail(true)}><Menu size={22} /></button>
        <div className="talk-in">
          {!chat.messages.length && !writing && <Empty docs={docs} ready={ready} used={used} onPick={() => picker.current!.click()} onSummary={(doc) => send(`Summarise ${doc.name}`, doc.id)} />}
          {chat.messages.map((message) => message.role === "person" ? <h3 key={message.id} className="question">{message.text}</h3> : <Reply key={message.id} message={message} open={place?.source ?? null} onOpen={see} />)}
          {writing && (
            <>
              <h3 className="question">{writing.question}</h3>
              {writing.text ? <Answer text={writing.text} sources={[]} open={null} onOpen={() => {}} /> : !writing.part && <p className="working">{writing.looking && writing.looking !== writing.question ? `Looking for: ${writing.looking}` : "Looking through your documents"}</p>}
              {writing.part && <p className="working">{writing.part[1] > 1 ? `Reading part ${writing.part[0] + 1} of ${writing.part[1]}` : "Reading the document"}</p>}
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          {lost && <p className="error" role="alert">Pagewise is not running. Start it again on this computer.</p>}
          <div ref={end} className="end" />
        </div>
        {ready.length > 0 && <Composer used={used.length} total={ready.length} busy={!!writing} onSend={send} onStop={() => { stop.current?.abort(); setWriting(null); }} />}
      </main>

      {place && <Suspense fallback={<aside className="desk" />}><Viewer place={place} onPage={(page) => setPlace({ ...place, page })} onClose={() => setPlace(null)} /></Suspense>}
      {dragging && <div className="drop"><Upload size={40} /><strong>Drop to add</strong></div>}
    </div>
  );
}

function Setup({ engine }: { engine: Exclude<Engine, { state: "ready" }> }) {
  const go = () => void api("POST", "engine").catch(() => {});
  return (
    <main className="setup">
      <h1>Pagewise</h1>
      {engine.state === "missing" && (
        <>
          <p>Ask your documents questions, and see the page behind every answer.</p>
          <p>The AI runs on this computer, so your documents never leave it. It has to be downloaded once: {gigabytes(engine.bytes)}.</p>
          <button className="main" onClick={go}>Download {gigabytes(engine.bytes)}</button>
        </>
      )}
      {engine.state === "downloading" && (
        <>
          <p>Downloading the AI. You can close this page, it goes on as long as Pagewise runs.</p>
          <progress value={engine.done} max={engine.bytes} aria-label="Download" />
          <p>{gigabytes(engine.done)} of {gigabytes(engine.bytes)}</p>
        </>
      )}
      {engine.state === "starting" && <><p>Starting the AI. This takes up to half a minute.</p><progress aria-label="Starting" /></>}
      {engine.state === "failed" && <><p className="error" role="alert">{engine.error}</p><button className="main" onClick={go}>Try again</button></>}
    </main>
  );
}

/** Asks once more in the same place before something is gone. */
function Remove({ what, onRemove }: { what: string; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 4000);
    return () => clearTimeout(timer);
  }, [asking]);
  return asking ? <button className="sure" autoFocus onBlur={() => setAsking(false)} onClick={onRemove}>Remove</button> : <button className="icon bin" aria-label={`Remove ${what}`} onClick={() => setAsking(true)}><Trash2 size={16} /></button>;
}

function DocRow({ doc, used, onUse, onOpen, onRemove }: { doc: Doc; used: boolean; onUse: () => void; onOpen: () => void; onRemove: () => void }) {
  return (
    <li className="doc-row" data-state={doc.state}>
      <input type="checkbox" checked={used && doc.state === "ready"} disabled={doc.state !== "ready"} onChange={onUse} aria-label={`Use ${doc.name} for answers`} title="Use for answers" />
      <button className="name" disabled={doc.state !== "ready"} onClick={onOpen} title={doc.name}>{doc.name}</button>
      <Remove what={doc.name} onRemove={onRemove} />
      {doc.state === "reading" && <progress value={doc.progress} max={1} aria-label={`Reading ${doc.name}`} />}
      {doc.state === "failed" && <small role="alert">{doc.error}</small>}
    </li>
  );
}

function Empty({ docs, ready, used, onPick, onSummary }: { docs: Doc[]; ready: Doc[]; used: Doc[]; onPick: () => void; onSummary: (doc: Doc) => void }) {
  if (!ready.length) {
    const reading = docs.some((doc) => doc.state === "reading");
    return (
      <div className="empty">
        <h2>{reading ? "Reading your document" : "Which document shall we read?"}</h2>
        {!reading && <button className="dropzone" onClick={onPick}><FileText size={34} /><strong>Choose files or drop them here</strong><span>PDF, Word or text</span></button>}
      </div>
    );
  }
  return (
    <div className="empty">
      <h2>{used.length === 0 ? "Tick a document on the left to ask about it" : used.length === 1 ? `Ask about ${used[0]!.name}` : `Ask about your ${used.length} documents`}</h2>
      {used.length > 0 && <div className="offers">{used.slice(0, 4).map((doc) => <button key={doc.id} onClick={() => onSummary(doc)}>Summarise {doc.name}</button>)}</div>}
    </div>
  );
}

function Reply({ message, open, onOpen }: { message: Message; open: Source | null; onOpen: (source: Source) => void }) {
  const [copied, setCopied] = useState(false);
  const sources = order(message.text, message.sources);
  const copy = async () => {
    let text = message.text;
    sources.forEach((source, i) => (text = text.replaceAll(`[${source.n}]`, `<${i + 1}>`)));
    text = text.replace(/<(\d+)>/g, "[$1]");
    await navigator.clipboard.writeText([text, "", ...sources.map((source, i) => `[${i + 1}] ${source.name}, ${source.label}`)].join("\n").trim());
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="reply">
      <Answer text={message.text} sources={message.sources} open={open} onOpen={onOpen} />
      {sources.length > 0 && (
        <div className="sources">
          {sources.map((source, i) => <button key={source.n} aria-pressed={open === source} onClick={() => onOpen(source)}><b>{i + 1}</b><span>{source.name}</span><span>{source.label}</span></button>)}
          <button className="icon" aria-label={copied ? "Copied" : "Copy answer with sources"} title="Copy answer with sources" onClick={copy}>{copied ? <Check size={17} /> : <Copy size={17} />}</button>
        </div>
      )}
    </div>
  );
}

function Composer({ used, total, busy, onSend, onStop }: { used: number; total: number; busy: boolean; onSend: (question: string) => void; onStop: () => void }) {
  const [text, setText] = useState("");
  const send = () => {
    if (!text.trim() || busy || !used) return;
    onSend(text.trim());
    setText("");
  };
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <textarea aria-label="Your question" placeholder={used ? "Ask a question" : "Tick a document first"} value={text} maxLength={4000} rows={1} autoFocus
        onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
      {busy ? <button type="button" className="main icon" aria-label="Stop" onClick={onStop}><Square size={15} fill="currentColor" /></button> : <button className="main icon" aria-label="Ask" disabled={!text.trim() || !used}><ArrowUp size={20} /></button>}
      {total > 1 && <small>{used === total ? `Looks into all ${total} documents` : `Looks into ${used} of ${total} documents`}</small>}
    </form>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
