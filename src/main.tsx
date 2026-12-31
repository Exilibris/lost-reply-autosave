import { useEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { demo, loadFields, sendSave } from "./api.ts";
import { createAutosave, type Autosave, type Status } from "./autosave.ts";

const CARDS = [
  { card: "usual", title: "The usual form", repeat: false, about: "After silence it sends the newest text as a new save." },
  { card: "ours", title: "This form", repeat: true, about: "After silence it repeats the same save, then sends the newest text." },
];
const LABELS = { title: "Title", notes: "Notes" };
const STATUS: Record<Status | "loading" | "failed", string> = {
  loading: "Loading…",
  failed: "Could not load.",
  typed: "Not saved yet",
  saving: "Saving…",
  retrying: "Not confirmed yet. Trying again.",
  saved: "Saved",
  conflict: "This field was changed somewhere else.",
  refused: "The server did not accept this text.",
};

const autosaves: Record<string, Autosave> = {}; // filled once, when the records arrive
const retryAll = () => Object.values(autosaves).forEach((autosave) => autosave.retryNow());
addEventListener("online", retryAll);
addEventListener("beforeunload", (event) => {
  if (Object.values(autosaves).some((autosave) => autosave.getSnapshot().status !== "saved")) event.preventDefault();
});

type RowProps = ComponentProps<"textarea"> & { id: string; status: keyof typeof STATUS };
function Row({ id, status, children, ...input }: RowProps) {
  const name = id.split(".")[1] as keyof typeof LABELS;
  const Input = (name === "title" ? "input" : "textarea") as "textarea";
  return (
    <div className="field" data-field={id}>
      <label htmlFor={id}>{LABELS[name]}</label>
      <Input id={id} aria-describedby={`${id}.status`} autoComplete="off" {...input} />
      <p id={`${id}.status`} role="status" className={status}>{STATUS[status]}</p>
      {children}
    </div>
  );
}

function Field({ id, autosave }: { id: string; autosave: Autosave }) {
  const { text, confirmed, status } = useSyncExternalStore(autosave.subscribe, autosave.getSnapshot);
  const input = useRef<HTMLTextAreaElement>(null);
  const choose = (choice: () => void) => () => {
    choice();
    input.current!.focus();
  };
  return (
    <Row id={id} status={status} ref={input} value={text} onChange={(event) => autosave.type(event.target.value)}>
      {status === "conflict" && (
        <div className="choice" role="group" aria-label="Choose a text">
          <p>The text on the server:</p>
          <blockquote>{confirmed.text || "(empty)"}</blockquote>
          <button onClick={choose(autosave.keepMine)}>Keep mine</button>
          <button onClick={choose(autosave.useTheirs)}>Use theirs</button>
        </div>
      )}
    </Row>
  );
}

function App() {
  const [phase, setPhase] = useState<"loading" | "failed" | "ready">("loading");
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  function load() {
    demo.changed = redraw;
    setPhase("loading");
    const ids = CARDS.flatMap(({ card, repeat }) => Object.keys(LABELS).map((name) => ({ id: `${card}.${name}`, repeat })));
    loadFields(ids.map(({ id }) => id)).then((records) => {
      for (const { id, repeat } of ids) autosaves[id] = createAutosave((save) => sendSave(id, save), records[id]!, { repeat });
      setPhase("ready");
    }).catch(() => setPhase("failed"));
  }
  useEffect(load, []);

  function set(change: Partial<typeof demo>) {
    Object.assign(demo, change);
    redraw();
    if (change.offline === false) retryAll();
  }
  return (
    <main>
      <h1>Lost reply autosave</h1>
      <p>The server stores your text, but its reply gets lost: only one of these forms blames somebody else.</p>
      <div className="controls">
        <button onClick={() => set({ armed: new Set(CARDS.map(({ card }) => card)) })}>Lose the next reply</button>
        <label><input type="checkbox" checked={demo.slow} onChange={(e) => set({ slow: e.target.checked })} />Slow saves</label>
        <label><input type="checkbox" checked={demo.offline} onChange={(e) => set({ offline: e.target.checked })} />Offline</label>
        <a href="/" target="_blank">Open a second tab</a>
      </div>
      <div className="cards">
        {CARDS.map(({ card, title, about }) => (
          <section key={card} aria-labelledby={card}>
            <h2 id={card}>{title}</h2>
            <p>{about}</p>
            {demo.armed.has(card) && <p className="armed">The next reply to this card will be lost.</p>}
            {Object.keys(LABELS).map((name) => `${card}.${name}`).map((id) =>
              phase === "ready" ? <Field key={id} id={id} autosave={autosaves[id]!} /> : (
                <Row key={id} id={id} status={phase} placeholder={STATUS[phase]} disabled>
                  {phase === "failed" && <button onClick={load}>Try again</button>}
                </Row>
              ))}
          </section>
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
