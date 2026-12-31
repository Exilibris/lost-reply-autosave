import { expect } from "@playwright/test";
import { test } from "../playwright.config.ts";

const KEY = "ours.title";
test("10. every row of the server contract, over HTTP", async ({ baseURL }) => {
  let sent = 0;
  const call = (path: string, init?: RequestInit) => (sent++, fetch(new URL(path, baseURL), init));
  const put = async (body: unknown, { key = KEY, demo = "" } = {}) => {
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    return call(`/api/fields/${key}`, { method: "PUT", body: raw, headers: { "x-demo": demo } });
  };
  const answer = async (reply: Response) => [reply.status, await reply.json()];
  const record = async () => (await (await call("/api/fields")).json())[KEY];

  const first = await (await call("/api/fields")).json();
  expect(Object.keys(first).sort()).toEqual(["ours.notes", "ours.title", "usual.notes", "usual.title"]);
  const { version: v, text: start } = first[KEY];
  expect(first[KEY]).toEqual({ version: expect.any(Number), text: expect.stringMatching(/./) });

  // Row 2: refused, and nothing is stored.
  const good = { saveId: "a1", base: v, text: "Hello" };
  expect((await put(good, { key: "nobody.title" })).status).toBe(404);
  expect((await put(good, { key: "constructor" })).status).toBe(404);
  const bad = ["", "{", "null", "[]", {}, { ...good, saveId: "" }, { ...good, base: "1" }, { ...good, base: 1.5 },
    { ...good, text: null }, { ...good, text: "x".repeat(2001) }];
  for (const body of bad) expect((await put(body)).status, JSON.stringify(body)).toBe(400);
  expect((await put({ ...good, text: "x".repeat(16 * 1024) })).status).toBe(413);
  expect(await record()).toEqual({ version: v, text: start });
  // Rows 4, 3 and 5: stored, known already, conflict.
  expect(await answer(await put(good))).toEqual([200, { version: v + 1 }]);
  expect(await answer(await put(good))).toEqual([200, { version: v + 1 }]);
  expect(await record()).toEqual({ version: v + 1, text: "Hello" });
  const other = { saveId: "b1", base: v, text: "Other" };
  expect(await answer(await put(other))).toEqual([409, { version: v + 1, text: "Hello" }]);
  expect(await answer(await put({ ...other, base: v + 1, text: "é".repeat(2000) }))).toEqual([200, { version: v + 2 }]);
  // A late copy of the first save changes nothing.
  expect(await answer(await put(good))).toEqual([409, { version: v + 2, text: "é".repeat(2000) }]);
  // Faults: the headers arrive, the body does not, the save is stored once. A slow save waits first.
  const lost = await put({ saveId: "c1", base: v + 2, text: "Lost" }, { demo: "lose-reply" });
  expect(lost.status).toBe(200);
  await expect(lost.text()).rejects.toThrow();
  expect(await record()).toEqual({ version: v + 3, text: "Lost" });
  const slow = put({ saveId: "d1", base: v + 3, text: "Slow" }, { demo: "slow" });
  await new Promise((done) => setTimeout(done, 1000));
  expect((await record()).text).toBe("Lost");
  expect(await answer(await slow)).toEqual([200, { version: v + 4 }]);

  // Row 1: all endpoints share one budget of 120 requests a minute.
  while (sent < 120) expect((await call("/api/fields")).status).toBe(200);
  const over = await put({ saveId: "e1", base: v + 4, text: "Over" });
  expect(over.status).toBe(429);
  expect(over.headers.get("retry-after")).toMatch(/^([1-9]|[1-5]\d|60)$/);
  expect((await call("/api/fields")).status).toBe(429);
});
