import type { Known, Reply, Save } from "./autosave.ts";

const TIMEOUT = 10_000;
const silence: Reply = { kind: "silence" };

/** What the control bar sets. `armed` holds the cards whose next reply will be lost. */
export const demo = { slow: false, offline: false, armed: new Set<string>(), changed: () => {} };

const isRecord = (value: Known | undefined) => Number.isInteger(value?.version) && typeof value?.text === "string";

export async function loadFields(keys: string[]): Promise<Record<string, Known>> {
  if (demo.offline) throw new Error("Offline");
  const records = await (await fetch("/api/fields", { signal: AbortSignal.timeout(TIMEOUT) })).json();
  if (!keys.every((key) => isRecord(records[key]))) throw new Error("Unreadable records");
  return records;
}

export async function sendSave(key: string, save: Save): Promise<Reply> {
  if (demo.offline) return silence;
  const lose = demo.armed.delete(key.split(".")[0]!);
  demo.changed();
  try {
    const reply = await fetch(`/api/fields/${key}`, {
      method: "PUT", body: JSON.stringify(save), signal: AbortSignal.timeout(TIMEOUT),
      headers: { "Content-Type": "application/json", "x-demo": `${demo.slow ? "slow" : ""} ${lose ? "lose-reply" : ""}` },
    });
    if (reply.status === 429) {
      const seconds = Number(reply.headers.get("Retry-After"));
      return seconds > 0 ? { kind: "wait", ms: Math.min(seconds * 1000, 2 ** 31 - 1) } : silence;
    }
    if (reply.status >= 400 && reply.status < 500 && reply.status !== 409) return { kind: "refused" };
    const body = await reply.json();
    if (reply.status === 200 && Number.isInteger(body.version)) return { kind: "saved", version: body.version };
    if (reply.status === 409 && isRecord(body)) return { kind: "conflict", theirs: body };
  } catch {
    // A network error, a timeout or an unreadable body: the save may be stored or not.
  }
  return silence;
}
