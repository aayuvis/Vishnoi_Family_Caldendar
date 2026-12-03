// Shared editing with no sign-in: PIN only. Device A turns editing on once (editing key in Settings) and
// adds an event; device B (a separate browser, just the PIN) sees it and can edit too; the file
// "committed" to GitHub is ciphertext only — the editing key included.
// GitHub's contents API is mocked with its real semantics (sha required to update, 409 on a stale sha).
import { createRequire } from "module"; import http from "http"; import fs from "fs"; import path from "path";
const require = createRequire(import.meta.url); const { chromium } = require("playwright");
const docs = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "docs");
const phrase = fs.readFileSync(path.join(docs, "..", "travel-calendar", "passphrase.txt"), "utf8").trim();
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const srv = http.createServer((q, r) => {
  const f = path.join(docs, decodeURIComponent(q.url.split("?")[0]).replace(/\/$/, "/index.html"));
  if (f.endsWith("family-data.js") || !f.startsWith(docs) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(r);
}).listen(0);
const base = `http://127.0.0.1:${srv.address().port}/`;
let file = null, n = 0, puts = [];   // the repo file: {content (base64), sha}
async function github(route) {
  const q = route.request(), auth = q.headers()["authorization"];
  if (auth && auth !== "Bearer TEST_TOKEN") return route.fulfill({ status: 401, json: { message: "Bad credentials" } });
  if (q.method() === "PUT" && !auth) return route.fulfill({ status: 404, json: { message: "Not Found" } }); // public repo: read yes, write no
  if (q.method() === "GET") return file ? route.fulfill({ json: { sha: file.sha, content: file.content.replace(/(.{60})/g, "$1\n") } }) : route.fulfill({ status: 404, json: { message: "Not Found" } });
  if (q.method() === "PUT") {
    const b = JSON.parse(q.postData()); puts.push(b);
    if ((file && b.sha !== file.sha) || (!file && b.sha)) return route.fulfill({ status: 409, json: { message: "sha mismatch" } });
    file = { content: b.content, sha: "sha" + ++n }; return route.fulfill({ status: 201, json: { content: { sha: file.sha } } });
  }
}
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok  " : "  FAIL") + " " + m); if (!c) fails++; };
const b = await chromium.launch();
const device = async () => { const c = await b.newContext({ timezoneId: "America/Los_Angeles" }); await c.route("https://api.github.com/**", github); const p = await c.newPage(); p.errs = []; p.on("pageerror", e => p.errs.push(e.message)); return p; };
const open = async p => { await p.goto(base); await p.waitForSelector("dialog[open] input[name=pin]"); await p.fill("input[name=pin]", phrase);
  await p.waitForFunction(() => window.__vfc?.S.mode === "shared", null, { timeout: 20000 }); };

const A = await device(); await open(A);
ok(!(await A.$("dialog[open]")), "A: the family PIN opens it — no sign-in");
// before the editing key: view only, and a save explains why
await A.keyboard.press("n"); await A.fill("input[name=title]", "x"); A.once("dialog", d => { ok(/editing key/.test(d.message()), "A: without the key, saving explains how to switch editing on"); d.accept(); });
await A.click("[data-save]"); await A.waitForTimeout(300); await A.click("button[value=cancel]");
ok(!file, "A: nothing written without the key");
// turn editing on, once
await A.click("#settingsBtn"); await A.fill("input[name=ghtoken]", "TEST_TOKEN"); await A.click("[data-save-settings]");
await A.waitForFunction(() => /switched on/.test(document.querySelector("#status").textContent), null, { timeout: 20000 });
ok(!!file, "A: editing key saved into the family file");
ok((await A.textContent("#now")).includes("Family vacation") && /misses <b>\d+ school day/i.test(await A.innerHTML("#now")), "A: family-vacation card with school days missed");
await A.keyboard.press("n");
await A.fill("input[name=title]", "Amrita · Dentist"); await A.click("[data-pick-person=amrita]");
await A.fill("input[name=start]", "2026-12-08"); await A.fill("input[name=end]", "2026-12-08"); await A.click("[data-save]");
await A.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 20000 });
ok(file && puts.length === 2 && puts.every(x => x.message === "Family calendar update"), "A: saved as a commit with a generic message");
const stored = Buffer.from(file.content, "base64").toString();
ok(/"ct":/.test(stored) && !/Dentist|Amrita|Australia|UA 839|TEST_TOKEN/.test(stored), "repo file is ciphertext (no titles, names or the editing key)");

const B = await device(); await open(B);
await B.keyboard.press("2");
ok((await B.textContent("#view")).includes("Amrita · Dentist"), "B: sees A's new event");
// B edits a built-in trip; A refreshes and sees it
await B.click("text=Ahana · Math Kangaroo — registration closes");
await B.fill("input[name=title]", "Ahana · Math Kangaroo — registration closes (registered ✓)"); await B.click("[data-save]");
await B.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 20000 });
await A.reload(); await A.waitForTimeout(500); await A.waitForFunction(() => window.__vfc?.S.mode === "shared", null, { timeout: 20000 }); await A.keyboard.press("2");
ok((await A.textContent("#view")).includes("(registered ✓)"), "A: sees B's edit to a built-in event");
// concurrent save: A writes while B holds a stale sha → B retries on top, nothing lost
const staleSha = file.sha;
await A.evaluate(() => document.querySelector("#addBtn").click()); await A.fill("input[name=title]", "Aayush · Board call"); await A.click("[data-save]");
await A.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 20000 });
await B.keyboard.press("n"); await B.fill("input[name=title]", "Ahana · Piano"); await B.click("[data-save]");
await B.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 20000 });
await B.keyboard.press("2"); const bv = await B.textContent("#view");
ok(bv.includes("Aayush · Board call") && bv.includes("Ahana · Piano") && file.sha !== staleSha, "both concurrent saves kept");
// delete
await B.click("text=Ahana · Piano"); B.once("dialog", d => d.accept()); await B.click("[data-del]");
await B.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 20000 });
ok(!(await B.textContent("#view")).includes("Ahana · Piano"), "delete works");
// the bare URL (no link) shows nothing private
const C = await device(); await C.goto(base); await C.waitForSelector("dialog[open] input[name=pin]");
ok(!(await C.textContent("#view")).includes("Australia"), "bare URL: locked, nothing shown");
ok(A.errs.length + B.errs.length === 0, "no page errors " + [...A.errs, ...B.errs].join(" | "));
await b.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all passed"); process.exit(fails ? 1 : 0);
