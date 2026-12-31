export type Known = { version: number; text: string };
export type Save = { saveId: string; base: number; text: string };
export type Reply =
  | { kind: "saved"; version: number }
  | { kind: "conflict"; theirs: Known }
  | { kind: "refused" }
  | { kind: "wait"; ms: number }
  | { kind: "silence" };
export type Status = "typed" | "saving" | "retrying" | "saved" | "conflict" | "refused";
export type Autosave = ReturnType<typeof createAutosave>;

const SAVE_AFTER = 1000;
const LONGEST_DELAY = 30_000;

/** The save logic of one field. `send` must always resolve: a failure is `silence`. */
export function createAutosave(send: (save: Save) => Promise<Reply>, start: Known, { repeat }: { repeat: boolean }) {
  let text = start.text;
  let confirmed = start; // the last record the server told us about
  let pending: Save | undefined; // frozen until the server gives a definite answer
  let stopped: "conflict" | "refused" | undefined;
  let out = false; // a request is on its way
  let failures = 0; // of the pending save
  let notBefore = 0; // set by Retry-After
  let timer: ReturnType<typeof setTimeout> | undefined; // the save timer, or the delay before a repeat
  let snapshot = { text, confirmed, status: "saved" as Status };
  const listeners = new Set<() => void>();

  function changed() {
    const settled = stopped ?? (text === confirmed.text ? "saved" : "typed");
    snapshot = { text, confirmed, status: pending ? (failures ? "retrying" : "saving") : settled };
    for (const listener of listeners) listener();
  }
  function setTimer(run?: () => void, ms?: number) {
    clearTimeout(timer);
    timer = run && setTimeout(run, ms);
  }

  /** Starts at the first unsaved letter. More typing does not reset it. */
  function startSaveTimer() {
    if (pending || stopped) return;
    if (text === confirmed.text) setTimer();
    else if (!timer) setTimer(save, SAVE_AFTER);
  }
  const newSave = (): Save => ({ saveId: crypto.randomUUID(), base: confirmed.version, text });

  function save() {
    pending = text === confirmed.text ? undefined : newSave();
    failures = 0;
    if (pending) void attempt(pending);
    else changed();
  }

  async function attempt(sent: Save) {
    setTimer();
    out = true;
    changed();
    const reply = await send(sent);
    out = false;
    if (reply.kind === "silence" || reply.kind === "wait") {
      // Nobody knows if the save was stored. Ask again with the same save, not with the newest text.
      const delay = reply.kind === "wait" ? reply.ms : Math.min(1000 * 2 ** failures, LONGEST_DELAY);
      notBefore = reply.kind === "wait" ? Date.now() + delay : 0;
      failures++;
      setTimer(again, delay);
    } else {
      pending = undefined;
      if (reply.kind === "saved") confirmed = { version: reply.version, text: sent.text };
      if (reply.kind === "conflict") [stopped, confirmed] = ["conflict", reply.theirs];
      if (reply.kind === "refused" && text === sent.text) stopped = "refused";
      startSaveTimer();
    }
    changed();
  }
  function again() {
    if (!repeat) pending = newSave(); // the usual form: this one line causes the false conflict
    void attempt(pending!);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    type(next: string) {
      text = next;
      if (stopped === "refused") stopped = undefined;
      startSaveTimer();
      changed();
    },
    /** Skips the growing delay, for example when the browser is online again. */
    retryNow() {
      if (pending && !out && Date.now() >= notBefore) again();
    },
    /** `confirmed` is their record by now, so a third change in between is a new conflict. */
    keepMine() {
      if (stopped !== "conflict") return;
      stopped = undefined;
      save();
    },
    useTheirs() {
      if (stopped !== "conflict") return;
      stopped = undefined;
      text = confirmed.text;
      changed();
    },
  };
}
