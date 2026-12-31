# Lost reply autosave

A form saves your text. The server stores it, but the reply gets lost on the way back. The usual form tries again with the old version number, and the server refuses it. The form then says "This field was changed somewhere else". Nobody changed it. It was you.

**What this example proves: your own save never comes back to you as somebody else's change, and a real change by somebody else is never overwritten without asking.** The first limit below names the one case in which the form cannot say whose change came first.

```mermaid
sequenceDiagram
  participant F as form
  participant S as server
  F->>S: save a1, base 1, "Hello"
  Note over S: stored as version 2
  S--xF: reply lost
  Note over F: the person types " world"
  F->>S: the same save a1, base 1, "Hello"
  S->>F: a1 is already stored, version 2
  F->>S: save a2, base 2, "Hello world"
  S->>F: stored, version 3
```

The idea in one line: **after silence, repeat the same request, not the newest text.**

## Run it

You need Node 22.18 or newer. No API key, no account.

```bash
npm ci
npm run demo
```

Open the address it prints. Press **Lose the next reply**, then change the title in both cards. The usual form reports a conflict and shows your own text as the text of somebody else. The other form says "Not confirmed yet. Trying again." and then "Saved".

More to try: **Slow saves** and typing on, **Offline** and coming back, or **Open a second tab** and changing the same field in both tabs. That last one is a real conflict, and both forms ask you.

The tests run in a real browser:

```bash
npx playwright install chromium
npm test
npm run typecheck
```

`playwright install` removes browsers that no installed Playwright version needs any more. To keep this one apart, set `PLAYWRIGHT_BROWSERS_PATH` to a folder of your own for both commands.

## How it works

**The server** (`src/server.ts`) keeps one record per field: `version`, `text` and `saveId`, the id of the last save it stored. `PUT /api/fields/<key>` takes `{ saveId, base, text }`, where `base` is the version the person started from. The checks run in this order:

| Case | Answer |
|---|---|
| over the request budget | 429 with `Retry-After` |
| unknown field; bad body or text too long; body too large | 404; 400; 413 |
| `saveId` is the one stored last | 200 with the version, **nothing written** |
| `base` is the current version | store it, raise the version, 200 |
| anything else | 409 with the current record |

**The form** (`src/autosave.ts`, no React inside) follows these rules:

1. One save at a time. Typing during a save changes only the text in the field.
2. A save that is out is frozen. Its id, base and text stay the same until the server gives a definite answer.
3. Silence is not an answer. A network error, 10 seconds without a reply, a 5xx or a 200 with an unreadable body means "unknown". The same save goes out again, after a growing delay. A 429 waits for `Retry-After`.
4. The last text wins. When the save is confirmed and the text has changed since, the next save follows.
5. A reply never writes into the field, so the cursor cannot jump.
6. A conflict stops saving, and your text stays editable. "Keep mine" saves it on top of their version. If somebody changes the field once more in between, you get a new conflict, not an overwrite.
7. When the browser is online again, the form tries at once.
8. The save timer starts at the first unsaved letter and is not reset by more typing, so nonstop typing is saved too.

The usual form is the same code with `repeat: false`. One line in `src/autosave.ts` makes the difference: after silence it builds a new save from the newest text.

## What the tests check

| Test | It proves |
|---|---|
| 1 | with a lost reply, the usual form shows a false conflict and this form does not |
| 2 | the repeat is equal to the first request byte for byte, and the newest text follows |
| 3, 4 | a real conflict shows both texts, overwrites nothing, and both buttons work, also after a third change |
| 5 | two tabs with different fields have no conflict |
| 6 | never two saves of a field at once, and a reply moves neither the text nor the cursor |
| 7 | offline is never shown as "Saved", and the text is stored soon after the return |
| 8 | half a reply, a 503, no reply and a 429 repeat the same save; a 400 waits for the next edit |
| 9 | 390 and 1440 px, keyboard only, reduced motion |
| 10 | every row of the server contract over HTTP |

Each test was also tried against code that was broken on purpose, and it failed as it should.

## Decisions and what they cost

- **A save id, not a comparison of texts.** Comparing often works, but it fails when the server cleans up the text. Cost: one more value per record.
- **Only the last save id is kept.** Cost: the first limit below.
- **A version per field, not per form,** so edits of different fields never conflict. Cost: rules across several fields need another design.
- **No merging of texts, and unsaved text lives in the tab only.** Cost: a click for each real conflict, and a crashed tab loses its text. Closing a tab with unsaved text asks first.
- **There is no last attempt.** The form tries again after 1, 2, 4 seconds and so on, up to 30, because giving up would strand the text. Cost: a small request every 30 seconds while the server is away.
- **A request budget: 120 a minute for each address.** One person who types without a pause needs 60. The page loads the records once and never polls, so an idle tab sends nothing. Cost: many people behind one address share the budget, and then their saves wait.
- **The demo runs the built page.** Vite's development client may reload the page after a lost connection and erase typed text. Cost: no hot reload.
- **The lost reply is cut after the headers.** When a connection dies before any reply, Chromium may repeat the `PUT` by itself and hide the problem. Cost: the demo shows one kind of lost reply; the tests add others.

## Similar projects

The idea is not new. What this example adds is small: the false conflict and the fix side by side, in a form you can try, with a test for each rule. As of 2026-12-31, from public pages; I ran none of this code.

- [RFC 9110, section 13.1.1](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.1) allows a server to answer a stale save with success if the change is already in place, "perhaps because the prior response was lost".
- [TanStack DB offline transactions](https://tanstack.com/db/latest/docs/guides/offline-transactions) keeps an outbox and sends the same idempotency key with each attempt. Use it if you want a library.
- [Replicache](https://doc.replicache.dev/reference/server-push) numbers every change, and the server must ignore numbers it has already seen.
- [note-taker, change 18](https://github.com/billy-the-ape/note-taker/pull/18) and [bettercollected, change 1434](https://github.com/bettercollected/bettercollected/pull/1434) fix the same bug in real editors. Both also send the unanswered save again first. They recognise it by comparing content instead of an id.

## Limits

- If our reply is lost and another tab then changes the field, the form shows the conflict, but it cannot say that your text was stored first.
- Two tabs that type the same text still get a conflict.
- "Saved" means in the server's memory. A restart loses it; reload the page then.
- "Use theirs" drops your text, and there is no undo.
- A change from another tab appears only when you save the same field or reload.
- One server process and no sign-in. A version for a network needs access control, and a database transaction around the checks.
- The tests run in Chromium only.

Left out on purpose: live updates and a history of changes.

## License

MIT
