// The public-site path: no plain family-data.js, only the encrypted file. Wrong PIN → error;
// right PIN → trips appear; "remember" → opens by itself next visit.  node tools/check-lock.mjs
import { createRequire } from "module"; import http from "http"; import fs from "fs"; import path from "path";
const require = createRequire(import.meta.url); const { chromium } = require("playwright");
const docs = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "docs");
const phrase = process.env.VFC_PASSPHRASE || fs.readFileSync(path.join(docs, "..", "travel-calendar", "passphrase.txt"), "utf8").trim();
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
const srv = http.createServer((q, r) => {
  const f = path.join(docs, decodeURIComponent(q.url.split("?")[0]).replace(/\/$/, "/index.html"));
  if (f.endsWith("family-data.js") || !f.startsWith(docs) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" }); fs.createReadStream(f).pipe(r);
}).listen(0);
const url = `http://127.0.0.1:${srv.address().port}/`;
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok  " : "  FAIL") + " " + m); if (!c) fails++; };
const b = await chromium.launch(); const ctx = await b.newContext({ timezoneId: "America/Los_Angeles" }); const p = await ctx.newPage();
const errs = []; p.on("pageerror", e => errs.push(e.message));
await p.goto(url); await p.waitForSelector("dialog[open] input[name=pin]");
ok(await p.isVisible("text=isn't strong security"), "PIN screen says it is a deterrent, not security");
ok(!(await p.textContent("#view")).includes("Australia"), "locked: no trips before the passphrase");
await p.fill("input[name=pin]", "1234");
await p.waitForSelector("[data-err]:not([hidden])"); ok(true, "wrong PIN refused (auto-submits at 4 digits)");
await p.fill("input[name=pin]", phrase);
await p.waitForFunction(() => !document.querySelector("dialog[open]"), null, { timeout: 15000 });
await p.keyboard.press("2");
const ag = await p.textContent("#view");
ok(ag.includes("Australia trip") && ag.includes("UA 839") && ag.includes("Math Kangaroo"), "unlocked: trips + Ahana's milestones");
ok(!(await p.$("#hero")) && (await p.$eval("#view", v => v.compareDocumentPosition(document.querySelector("#now")) & Node.DOCUMENT_POSITION_FOLLOWING)), "no photo banner; calendar above the cards");
await p.reload(); await p.waitForTimeout(2500);
ok(!(await p.$("dialog[open]")) && (await p.textContent("#view")).includes("UA 839"), "remembered: opens without asking");
ok(errs.length === 0, "no errors " + errs.join(" | "));
await b.close(); srv.close();
console.log(fails ? `${fails} FAILED` : "all passed"); process.exit(fails ? 1 : 0);
