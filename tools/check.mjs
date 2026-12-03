// Browser check of docs/ with the private seed: times, ranges, the Ahana tab, add/edit, overflow, themes.
//   node tools/check.mjs [outDir]      (needs docs/family-data.js — run travel-calendar/build_seed.py first)
import { createRequire } from "module"; import path from "path"; import fs from "fs";
const require = createRequire(import.meta.url); const { chromium } = require("playwright");
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = process.argv[2] || "/tmp"; const url = "file://" + root + "/docs/index.html";
let fails = 0; const ok = (c, m) => { console.log((c ? "  ok  " : "  FAIL") + " " + m); if (!c) fails++; };

const b = await chromium.launch();
for (const [label, vp] of [["desktop", { width: 1280, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, timezoneId: "America/Los_Angeles" });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", e => errs.push(e.message)); p.on("console", m => m.type() === "error" && !/fonts\.g/.test(m.text()) && errs.push(m.text()));
  await p.goto(url); await p.waitForSelector(".day");
  console.log(label);
  ok(errs.length === 0, "no errors " + errs.join(" | "));
  const today = await p.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(Date.now()));
  // month: December 2026 travel range
  await p.evaluate(() => { window.__vfc.S.cursor = "2026-12-01"; }); await p.keyboard.press("ArrowRight"); await p.keyboard.press("ArrowLeft");
  const away = await p.$$eval(".day.away", d => d.map(x => x.dataset.day));
  ok(away.includes("2026-12-06") && away.includes("2026-12-27") && !away.includes("2026-12-05") && !away.includes("2026-12-28"), `Aayush away Dec 6–27 (${away[0]}…${away.at(-1)})`);
  // February 2027: Vegas 1–3, Sydney 13–20, flights
  await p.evaluate(() => { window.__vfc.S.cursor = "2027-01-01"; }); await p.keyboard.press("ArrowRight");
  // bars span days: expand each bar's from..to into the days it covers
  const feb = await p.$$eval(".day", (d, bars) => { const m = Object.fromEntries(d.map(x => [x.dataset.day, []]));
    for (const b of document.querySelectorAll(".ev[data-from]")) for (const k of Object.keys(m)) if (k >= b.dataset.from && k <= b.dataset.to) m[k].push(b.title);
    return m; });
  ok(await p.$$eval(".ev", e => e.filter(x => /Sydney trip/.test(x.title)).length) <= 2, "a trip is one bar per week, not one chip per day");
  ok(feb["2027-02-01"].some(t => /Vegas/.test(t)) && feb["2027-02-03"].some(t => /Vegas/.test(t)) && !feb["2027-02-04"].some(t => /Vegas/.test(t)), "Vegas Feb 1–3");
  ok(feb["2027-02-13"].some(t => /Sydney trip/.test(t)) && feb["2027-02-20"].some(t => /Sydney trip/.test(t)) && !feb["2027-02-21"].some(t => /Sydney trip/.test(t)), "Sydney Feb 13–20");
  ok(feb["2027-02-11"].some(t => /UA 839/.test(t)), "UA 839 on Thu 11 Feb (LA)");
  // holidays: icons on the day, toggled by the Hindu / US chips
  await p.evaluate(() => { window.__vfc.S.cursor = "2027-10-01"; }); await p.keyboard.press("ArrowRight"); await p.keyboard.press("ArrowLeft");
  const hol = await p.$$eval(".day", d => Object.fromEntries(d.map(x => [x.dataset.day, x.querySelector(".hol")?.title || ""])));
  ok(/Karwa Chauth/.test(hol["2027-10-18"]) && /Diwali/.test(hol["2027-10-29"]) && /Halloween/.test(hol["2027-10-31"]) && !/Dussehra|Dhanteras|Bhai Dooj/.test(Object.values(hol).join(" ")), "Oct 2027: Karwa Chauth 18, Diwali 29, Halloween 31 — no other Indian festivals");
  ok(await p.$eval('.day[data-day="2027-10-29"] .hol .hi', x => x.textContent === "🪔"), "Diwali marked with a diya icon");
  await p.click("[data-hol=hindu]");
  ok(!(await p.$('.day[data-day="2027-10-29"] .hol')) && !!(await p.$('.day[data-day="2027-10-31"] .hol')), "Hindu chip hides Hindu festivals, keeps US");
  await p.click("[data-hol=hindu]");
  await p.keyboard.press("ArrowRight");
  ok(/Thanksgiving/.test(await p.$eval('.day[data-day="2027-11-25"]', x => x.querySelector(".hol")?.title || "")), "Thanksgiving 2027 = Thu 25 Nov");
  await p.keyboard.press("2");
  const ag2 = await p.textContent("#view");
  ok(/Karwa Chauth/.test(ag2) && /Christmas/.test(ag2) && ag2.indexOf("Christmas") < ag2.indexOf("Math Kangaroo — registration"), "agenda: holidays in date order");
  // agenda: both zones shown for flights
  await p.keyboard.press("2");
  const agenda = await p.textContent("#view");
  ok(/Thu, Feb 11, 10:35 pm \(LA\) → Sat, Feb 13, 9:05 am \(Sydney\)/.test(agenda), "UA 839 10:35 pm LA → 9:05 am Sydney");
  ok(/Sat, Feb 20, 11:20 am \(Sydney\) → Sat, Feb 20, 6:00 am \(LA\)/.test(agenda), "UA 842 11:20 am Sydney → 6:00 am LA");
  // Ahana
  await p.keyboard.press("3");
  const ah = await p.textContent("#view");
  const days = Math.round((Date.parse("2026-12-31") - Date.parse(today)) / 864e5);
  ok(ah.includes("Math Kangaroo — registration closes") && ah.includes("All-US Rank 14"), "Ahana: deadline + wins");
  ok(await p.$$eval("#view .big", (b, d) => b.some(x => x.textContent.startsWith(String(d))), days), `registration countdown = ${days} days`);
  // overflow (measure the document, not innerWidth — Chromium widens it under emulation)
  for (const v of ["1", "2", "3"]) { await p.keyboard.press(v);
    const w = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    ok(w[0] <= w[1], `no sideways scroll on view ${v} (${w})`); }
  // add a local event by keyboard
  await p.keyboard.press("1"); await p.keyboard.press("n");
  await p.fill("input[name=title]", "Amrita · Test offsite"); await p.click("[data-pick-person=amrita]");
  await p.fill("input[name=start]", today); await p.fill("input[name=end]", today); await p.click("[data-save]"); await p.keyboard.press("t");
  ok((await p.$$eval(".ev", e => e.map(x => x.title))).includes("Amrita · Test offsite"), "add event (device mode)");
  // themes
  for (const t of ["ivory", "heritage", "slate", "midnight"]) {
    await p.click("#settingsBtn"); await p.click(`[data-theme-pick=${t}]`); await p.click("#dlgBody button[value=close]"); await p.keyboard.press("1");
    await p.evaluate(() => { window.__vfc.S.cursor = "2026-12-01"; }); await p.keyboard.press("ArrowRight"); await p.keyboard.press("ArrowLeft");
    await p.screenshot({ path: `${out}/${label}-${t}.png`, fullPage: label === "desktop" });
  }
  await ctx.close();
}
await b.close();
console.log(fails ? `${fails} FAILED` : "all passed"); process.exit(fails ? 1 : 0);
