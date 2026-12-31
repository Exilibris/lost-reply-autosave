import { expect, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { test } from "../playwright.config.ts";

const CONFLICT = "This field was changed somewhere else.";
const RETRYING = "Not confirmed yet. Trying again.";
const FIELDS = "**/api/fields/*";

function at(page: Page, key: string) {
  const box = page.locator(`[data-field="${key}"]`);
  const [input, status] = [box.getByRole("textbox"), box.getByRole("status")];
  return { box, input, status, button: (name: string) => box.getByRole("button", { name }) };
}
async function open(page: Page, key: string) {
  await page.goto("/");
  await expect(at(page, key).input).toBeEnabled();
  return at(page, key);
}
const stored = async (request: APIRequestContext, key: string) => (await (await request.get("/api/fields")).json())[key];
/** Somebody else saves, without a browser. */
async function change(request: APIRequestContext, key: string, text: string) {
  const { version } = await stored(request, key);
  const reply = await request.put(`/api/fields/${key}`, { data: { saveId: crypto.randomUUID(), base: version, text } });
  expect(reply.status()).toBe(200);
}
/** Sends the first save of the page through `first`, lets the others pass, and keeps every body with its time. */
async function onFirstSave(page: Page, first: (route: Route) => unknown) {
  const saves: { body: string; at: number }[] = [];
  await page.route(FIELDS, async (route) => {
    saves.push({ body: route.request().postData()!, at: Date.now() });
    await (saves.length === 1 ? first(route) : route.continue());
  });
  return saves;
}

test("1. a lost reply: the usual form blames somebody else, this form does not", async ({ page, request }) => {
  const [usual, ours] = [at(page, "usual.title"), await open(page, "ours.title")];
  const armed = page.getByText("The next reply to this card will be lost.");
  await page.getByRole("button", { name: "Lose the next reply" }).click();
  await expect(armed).toHaveCount(2);
  for (const { input } of [usual, ours]) await input.fill("Mine");
  await expect(usual.status).toHaveText(CONFLICT);
  await expect(ours.status).toHaveText("Saved");
  await expect(armed).toHaveCount(0);
  expect(await stored(request, "ours.title")).toEqual({ version: 2, text: "Mine" });
});

test("2. the repeat is the same save, and the newest text follows", async ({ page, request }) => {
  const { input, status } = await open(page, "ours.title");
  const saves = await onFirstSave(page, async (route) => {
    await route.fetch();
    await input.pressSequentially(" world");
    await route.abort();
  });
  await input.fill("Hello");
  await expect(status).toHaveText(RETRYING);
  await expect(status).toHaveText("Saved");
  expect(saves[1]!.body).toBe(saves[0]!.body);
  expect(saves.map((save) => JSON.parse(save.body).text)).toEqual(["Hello", "Hello", "Hello world"]);
  expect(await stored(request, "ours.title")).toEqual({ version: 3, text: "Hello world" });
});

test("3. two tabs, same field: the second tab asks and overwrites nothing", async ({ page, context, request }) => {
  const [first, second] = [await open(page, "ours.title"), await context.newPage()];
  const { box, input, status } = await open(second, "ours.title");
  const saves = await onFirstSave(second, (route) => route.continue());
  await first.input.fill("From the first tab");
  await expect(first.status).toHaveText("Saved");
  await input.fill("From the second tab");
  await expect(status).toHaveText(CONFLICT);
  await input.press("End");
  await input.pressSequentially(", and more");
  await second.waitForTimeout(1500); // longer than the save timer
  await expect(status).toHaveText(CONFLICT);
  await expect(box).toContainText("From the first tab");
  await expect(input).toHaveValue("From the second tab, and more");
  expect(saves).toHaveLength(1);
  expect((await stored(request, "ours.title")).text).toBe("From the first tab");
});

test("4. keep mine, use theirs, and a third change before the choice", async ({ page, request }) => {
  const { box, input, status, button } = await open(page, "ours.notes");
  const collide = async (theirs: string, mine: string) => {
    await change(request, "ours.notes", theirs);
    await input.fill(mine);
    await expect(status).toHaveText(CONFLICT);
    await expect(box).toContainText(theirs);
  };
  await collide("Theirs 1", "Mine 1");
  await button("Keep mine").click();
  await expect(status).toHaveText("Saved");
  expect((await stored(request, "ours.notes")).text).toBe("Mine 1");
  await collide("Theirs 2", "Mine 2");
  await button("Use theirs").click();
  await expect(input).toHaveValue("Theirs 2");
  await expect(status).toHaveText("Saved");
  expect((await stored(request, "ours.notes")).text).toBe("Theirs 2");
  await collide("Theirs 3", "Mine 3");
  await change(request, "ours.notes", "Theirs 4");
  await button("Keep mine").click();
  await expect(box).toContainText("Theirs 4");
  await expect(status).toHaveText(CONFLICT);
  await expect(input).toHaveValue("Mine 3");
  expect((await stored(request, "ours.notes")).text).toBe("Theirs 4");
});

test("5. two tabs, different fields: no conflict", async ({ page, context, request }) => {
  const tabs = [await open(page, "ours.title"), await open(await context.newPage(), "ours.notes")];
  for (const { input, status } of tabs) {
    await input.pressSequentially(" nonstop", { delay: 200 });
    await expect(status).toHaveText("Saved");
  }
  for (const key of ["ours.title", "ours.notes"]) {
    const { version, text } = await stored(request, key);
    expect(text).toContain(" nonstop");
    expect(version).toBeGreaterThan(2); // one save went out while the typing went on
  }
});

test("6. typing goes on during a save: one save at a time, and the reply moves nothing", async ({ page, request }) => {
  const held: Route[] = [];
  await page.route(FIELDS, (route) => void held.push(route));
  const { input, status } = await open(page, "ours.notes");
  await input.fill("one three");
  await expect(status).toHaveText("Saving…");
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(4, 4));
  await input.pressSequentially("two ");
  await page.waitForTimeout(1500); // longer than the save timer
  expect(held).toHaveLength(1);
  await expect(status).toHaveText("Saving…");
  await held[0]!.continue();
  await expect(status).toHaveText("Not saved yet");
  await expect(input).toHaveValue("one two three");
  expect(await input.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([8, 8]);
  await expect(status).toHaveText("Saving…");
  await held[1]!.continue();
  await expect(status).toHaveText("Saved");
  expect(held.map((route) => route.request().postDataJSON().text)).toEqual(["one three", "one two three"]);
  expect((await stored(request, "ours.notes")).text).toBe("one two three");
});

for (const how of ["the network", "the Offline box"]) {
  test(`7. offline by ${how}: never "Saved", and stored soon after the return`, async ({ page, context, request }) => {
    const offline = (off: boolean) =>
      how === "the network" ? context.setOffline(off) : page.getByLabel("Offline").setChecked(off);
    const { input, status } = await open(page, "ours.title");
    await offline(true);
    await input.fill("Written");
    await expect(status).toHaveText(RETRYING);
    await input.pressSequentially(" offline");
    await page.waitForTimeout(3500); // three attempts have failed, the next one is seconds away
    await expect(status).toHaveText(RETRYING);
    const asked = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    await (await asked).dismiss();
    await offline(false);
    await expect.poll(async () => (await stored(request, "ours.title")).text, { timeout: 2500 }).toBe("Written offline");
    await expect(status).toHaveText("Saved");
  });
}

const replies: [name: string, reply: (route: Route) => unknown, pause: number][] = [
  ["a 200 with half a body", async (route) => route.fulfill({ response: await route.fetch(), body: '{"vers' }), 900],
  ["a 503", (route) => route.fulfill({ status: 503 }), 900],
  ["no reply in 10 seconds", () => {}, 10_900],
  ["a 429", (route) => route.fulfill({ status: 429, headers: { "Retry-After": "2" } }), 2000],
];
for (const [name, reply, pause] of replies) {
  test(`8. ${name}: the same save goes out again`, async ({ page, request }) => {
    const saves = await onFirstSave(page, reply);
    const { input, status } = await open(page, "ours.title");
    await input.fill("Again");
    await expect(status).toHaveText(RETRYING, { timeout: 12_000 });
    // Coming back online may skip the growing delay, but not Retry-After.
    if (name === "a 429") await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(status).toHaveText("Saved");
    expect(saves.map((save) => save.body)).toEqual([saves[0]!.body, saves[0]!.body]);
    expect(saves[1]!.at - saves[0]!.at).toBeGreaterThanOrEqual(pause);
    expect(await stored(request, "ours.title")).toEqual({ version: 2, text: "Again" });
  });
}

test("8. a 400: nothing more is sent until the next edit", async ({ page, request }) => {
  const saves = await onFirstSave(page, (route) => route.fulfill({ status: 400 }));
  const { input, status } = await open(page, "ours.title");
  await input.fill("Refused");
  await expect(status).toHaveText("The server did not accept this text.");
  await page.waitForTimeout(1500);
  expect(saves).toHaveLength(1);
  await input.fill("Better");
  await expect(status).toHaveText("Saved");
  expect((await stored(request, "ours.title")).text).toBe("Better");
});

test("8. a failed load is not shown as an empty field", async ({ page }) => {
  await page.route("**/api/fields", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/");
  const { input, status, button } = at(page, "ours.title");
  await expect(status).toHaveText("Could not load.");
  await expect(input).toBeDisabled();
  await button("Try again").click();
  await expect(input).toHaveValue(/./);
});

for (const width of [390, 1440]) {
  test(`9. ${width} px: no sideways scroll, the keyboard is enough, reduced motion stands still`, async ({ page, request }) => {
    const moving = () => page.evaluate(() => document.getAnimations().length);
    let held!: Route;
    await onFirstSave(page, (route) => void (held = route));
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { input, status, button } = await open(page, "ours.notes");
    await change(request, "ours.notes", "long".repeat(50));
    await input.focus();
    await page.keyboard.type("Mine. ");
    await expect(status).toHaveText("Saving…");
    expect(await moving()).toBe(0);
    await held.continue();
    await expect(status).toHaveText(CONFLICT);
    expect(await moving()).toBe(0);
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const target of await page.locator("button, a, textarea, input:not([type=checkbox]), label:has(input)").all()) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press("Tab");
    await expect(button("Keep mine")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await expect(status).toHaveText("Saved");
  });
}
