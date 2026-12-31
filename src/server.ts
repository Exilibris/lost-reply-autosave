import type { IncomingMessage, ServerResponse } from "node:http";

const REQUESTS = 120; // per address, for all endpoints together
const WINDOW = 60_000;
const LONGEST_TEXT = 2000;
const LARGEST_BODY = 16 * 1024;
const SLOW = 3000;

/** The API as a middleware. Each call makes its own records, and they live in memory only. */
export function createApi() {
  const title = "Bicycle repair workshop";
  const notes = "Saturday at ten, in the yard behind the library.\nBring your own bicycle.";
  const texts = Object.entries({ "usual.title": title, "usual.notes": notes, "ours.title": title, "ours.notes": notes });
  const fields = new Map(texts.map(([key, text]) => [key, { version: 1, text, saveId: "" }]));
  const spent = new Map<string, number>();
  let windowEnd = 0;

  /** Seconds to wait, or 0 when the request is within the budget. */
  function overBudget(address: string) {
    const now = Date.now();
    if (now >= windowEnd) {
      spent.clear();
      windowEnd = now + WINDOW;
    }
    const count = (spent.get(address) ?? 0) + 1;
    spent.set(address, count);
    return count > REQUESTS ? Math.ceil((windowEnd - now) / 1000) : 0;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const wait = overBudget(req.socket.remoteAddress ?? "unknown");
    if (wait) return answer(res.setHeader("Retry-After", wait), 429, { error: "Too many requests" });

    if (req.method === "GET" && req.url === "/api/fields") {
      return answer(res, 200, Object.fromEntries([...fields].map(([key, { version, text }]) => [key, { version, text }])));
    }
    const field = req.method === "PUT" && fields.get(req.url!.replace("/api/fields/", ""));
    if (!field) return answer(res, 404, { error: "Not found" });
    const body = await readBody(req);
    if (body === undefined) return answer(res, 413, { error: "Body too large" });
    const save = parseSave(body);
    if (!save) return answer(res, 400, { error: "Bad save" });

    const demo = String(req.headers["x-demo"]);
    if (demo.includes("slow")) await new Promise((done) => setTimeout(done, SLOW));
    const cut = demo.includes("lose-reply");

    // Nothing below waits, so no other save can slip in between the checks and the write.
    if (save.saveId === field.saveId) return answer(res, 200, { version: field.version }, cut);
    if (save.base !== field.version) return answer(res, 409, { version: field.version, text: field.text }, cut);
    field.text = save.text;
    field.saveId = save.saveId;
    field.version++;
    answer(res, 200, { version: field.version }, cut);
  }

  return (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => {
    if (req.url?.startsWith("/api/")) handle(req, res).catch(next);
    else next();
  };
}

/** With `cut`, the headers and half of the body leave, then the connection dies. */
function answer(res: ServerResponse, status: number, value: object, cut = false) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store",
  });
  if (cut) res.write(body.slice(0, body.length / 2), () => res.destroy());
  else res.end(body);
}

/** Reads to the end, so that the refusal can be delivered, but keeps no more than the limit. */
async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= LARGEST_BODY) chunks.push(chunk);
  }
  return size <= LARGEST_BODY ? Buffer.concat(chunks).toString() : undefined;
}

function parseSave(body: string) {
  try {
    const { saveId, base, text } = JSON.parse(body) as Record<string, unknown>;
    if (typeof saveId !== "string" || saveId === "" || !Number.isInteger(base)) return;
    if (typeof text === "string" && text.length <= LONGEST_TEXT) return { saveId, base: base as number, text };
  } catch {} // not JSON, or not an object
}
