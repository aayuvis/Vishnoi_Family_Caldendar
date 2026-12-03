/* Vishnoi Family Calendar — one shared view of Aayush's travel, Amrita's calendar and Ahana's milestones.
   Data lives in Google Calendar (shared: both parents can edit). Without sign-in it shows the
   local seed (family-data.js, never committed) plus anything added on this device. */
(() => {
  "use strict";
  const C = window.FAMILY_CONFIG, HOME = C.homeTz, PEOPLE = C.people;
  const KINDS = { travel: "Travel", activity: "Activity", milestone: "Milestone", deadline: "Deadline", school: "School" };
  const API = "https://www.googleapis.com/calendar/v3";
  const SCOPE = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly";
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ── device prefs (never family data) ──────────────────────────────────────
  const pref = {
    get(k, d) { try { const v = localStorage.getItem("vfc." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("vfc." + k, JSON.stringify(v)); } catch {} },
  };
  const S = {
    view: pref.get("view", "month"),
    shown: new Set(pref.get("shown", Object.keys(PEOPLE))),
    hol: new Set(pref.get("hol", ["hindu", "us"])), // which holiday sets to show
    cursor: firstOfMonth(todayISO()),
    events: [], wins: [], inProgress: [],
    token: null, tokenExp: 0, cals: [], mode: "local",
    workEmail: pref.get("workEmail", ""),
  };

  // ── dates. All-day = ISO dates (inclusive end). Timed = epoch ms + the zones they were set in ──
  function todayISO() { return isoInTz(Date.now(), HOME); }
  function isoInTz(ms, tz) { return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms); }
  function addDays(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5); }
  function firstOfMonth(iso) { return iso.slice(0, 8) + "01"; }
  function addMonths(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); }
  const dowShort = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const fmtDate = (iso, o = {}) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC", ...o });
  const fmtTime = (ms, tz) => new Date(ms).toLocaleString("en-US", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).replace(" AM", " am").replace(" PM", " pm");
  const city = tz => tz === "America/Los_Angeles" ? "LA" : tz.split("/").pop().replace(/_/g, " ");
  /** "2027-02-11T22:35" in "America/Los_Angeles" → epoch ms */
  function zoned(local, tz) {
    const guess = Date.parse(local.length === 16 ? local + ":00Z" : local + "Z");
    const off = ms => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms).map(x => [x.type, x.value]));
      return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms; };
    let t = guess - off(guess); return guess - off(t);
  }
  function localInput(ms, tz) { // for <input type=datetime-local>
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(ms).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }
  /** first and last home-zone day an event touches */
  function span(e) {
    if (e.allDay) return [e.start, e.end];
    return [isoInTz(e.startMs, HOME), isoInTz(e.endMs - 1, HOME)];
  }

  // ── normalising ───────────────────────────────────────────────────────────
  const guessPerson = (title, fallback) => {
    for (const [k, p] of Object.entries(PEOPLE)) if (k !== "family" && new RegExp("\\b" + p.name + "\\b", "i").test(title)) return k;
    return fallback;
  };
  function fromSeed(x, src = "seed") {
    const e = { key: src + ":" + x.id, src, id: x.id, title: x.title, person: x.person || guessPerson(x.title, "family"), kind: x.kind || (x.allDay === false ? "travel" : "activity"),
      allDay: x.allDay !== false, location: x.location || "", notes: x.notes || "", invite: !!x.invite, tbc: /TBC/i.test(x.title + x.location) };
    if (e.allDay) { e.start = x.start; e.end = x.end; }
    else { e.startTz = x.startTz; e.endTz = x.endTz; e.startMs = zoned(x.start.slice(0, 16), x.startTz); e.endMs = zoned(x.end.slice(0, 16), x.endTz); }
    if (x.recurrence?.some(r => /FREQ=YEARLY/.test(r))) e.yearly = true;
    return e;
  }
  function fromGoogle(g, cal) {
    const priv = g.extendedProperties?.private || {}, def = C.calendars[cal.summary] || { person: cal.person || "family", kind: "activity" };
    const e = { key: "g:" + cal.id + ":" + g.id, src: "google", gid: g.id, calId: cal.id, calName: cal.summary, canEdit: ["owner", "writer"].includes(cal.accessRole),
      id: priv.tripId, title: g.summary || "(no title)", person: priv.person || (def.person === "family" ? guessPerson(g.summary || "", "family") : def.person),
      kind: priv.kind || (g.start.dateTime && def.person === "aayush" ? "travel" : def.kind), location: g.location || "", notes: g.description || "",
      recurring: !!g.recurringEventId, attendees: g.attendees || [] };
    e.invite = !!S.workEmail && e.attendees.some(a => a.email?.toLowerCase() === S.workEmail.toLowerCase());
    e.tbc = /TBC/i.test(e.title + e.location);
    if (g.start.date) { e.allDay = true; e.start = g.start.date; e.end = addDays(g.end.date, -1); }
    else { e.allDay = false; e.startMs = Date.parse(g.start.dateTime); e.endMs = Date.parse(g.end.dateTime);
      e.startTz = g.start.timeZone || cal.timeZone || HOME; e.endTz = g.end.timeZone || e.startTz; }
    return e;
  }
  /** expand yearly local events into the visible years */
  function occurrences(list) {
    const out = [], y0 = +todayISO().slice(0, 4);
    for (const e of list) {
      if (!e.yearly || !e.allDay) { out.push(e); continue; }
      for (let y = y0 - 1; y <= y0 + 2; y++) out.push({ ...e, key: e.key + ":" + y, start: y + e.start.slice(4), end: y + e.end.slice(4) });
    }
    return out;
  }
  const visible = () => S.events.filter(e => S.shown.has(e.person));
  const on = (e, iso) => { const [a, b] = span(e); return a <= iso && iso <= b; };
  // all-day sorts just before the first timed event of its (home-zone) day
  const sortKey = e => e.allDay ? (e._sk ??= zoned(e.start + "T00:00", HOME) - 1) : e.startMs;
  const isAway = iso => S.events.some(e => e.person === "aayush" && e.kind === "travel" && on(e, iso));

  // ── local store (this device only) ────────────────────────────────────────
  const local = { all: () => pref.get("local", []), save: l => pref.set("local", l) };

  function loadLocal() {
    const seed = window.FAMILY_SEED;
    const evs = (seed?.events || []).map(x => fromSeed(x));
    S.events = occurrences([...evs, ...local.all().map(x => fromSeed(x, "local"))]);
    S.wins = seed?.wins || []; S.inProgress = seed?.inProgress || [];
    S.mode = "local";
  }

  // ── Google ────────────────────────────────────────────────────────────────
  let tokenClient = null;
  function initGoogle() {
    if (!C.googleClientId) return;
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client"; s.async = true;
    s.onload = () => {
      tokenClient = google.accounts.oauth2.initTokenClient({ client_id: C.googleClientId, scope: SCOPE, callback: r => {
        if (r.error) return status("Google sign-in failed: " + r.error);
        S.token = r.access_token; S.tokenExp = Date.now() + (r.expires_in - 60) * 1000; pref.set("signedIn", true);
        loadGoogle();
      } });
      $("#signin").hidden = false;
      if (pref.get("signedIn", false)) tokenClient.requestAccessToken({ prompt: "" });
    };
    document.head.appendChild(s);
  }
  async function api(path, opt = {}) {
    if (!S.token || Date.now() > S.tokenExp) { tokenClient?.requestAccessToken({ prompt: "" }); throw new Error("Signing in again — try once more in a moment."); }
    const r = await fetch(API + path, { ...opt, headers: { Authorization: "Bearer " + S.token, "Content-Type": "application/json" } });
    if (r.status === 204) return null;
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || r.statusText);
    return j;
  }
  async function loadGoogle() {
    status("Loading from Google…");
    try {
      const list = (await api("/users/me/calendarList?minAccessRole=reader&maxResults=250")).items || [];
      const extra = pref.get("extraCals", {}); // {calId: person} chosen in Settings
      S.cals = list.map(c => ({ ...c, person: extra[c.id] }));
      const use = S.cals.filter(c => C.calendars[c.summary] || extra[c.id]);
      const tMin = addMonths(todayISO(), -6) + "T00:00:00Z", tMax = addMonths(todayISO(), 18) + "T00:00:00Z";
      const all = [];
      await Promise.all(use.map(async cal => {
        let page = "";
        do {
          const r = await api(`/calendars/${encodeURIComponent(cal.id)}/events?singleEvents=true&maxResults=2500&timeMin=${tMin}&timeMax=${tMax}${page ? "&pageToken=" + page : ""}`);
          (r.items || []).filter(g => g.status !== "cancelled").forEach(g => all.push(fromGoogle(g, cal)));
          page = r.nextPageToken;
        } while (page);
      }));
      S.events = all.concat(occurrences(local.all().map(x => fromSeed(x, "local"))));
      S.wins = window.FAMILY_SEED?.wins || []; S.inProgress = window.FAMILY_SEED?.inProgress || [];
      S.mode = "google";
      const missing = Object.keys(C.calendars).filter(n => !use.some(c => c.summary === n));
      status(`Google · ${use.length} calendar${use.length === 1 ? "" : "s"}` + (missing.length ? ` · not found: ${missing.join(", ")}` : ""));
      $("#signin").textContent = "Refresh";
    } catch (err) { status(err.message); }
    render();
  }
  function calFor(person, kind) {
    const writable = S.cals.filter(c => ["owner", "writer"].includes(c.accessRole));
    const want = person === "aayush" && kind === "travel" ? "Aayush Travel" : "Vishnoi Family";
    return writable.find(c => c.summary === want) || writable.find(c => C.calendars[c.summary]);
  }
  function googleBody(e, existing) {
    const b = { summary: e.title, location: e.location, description: e.notes, transparency: "opaque",
      extendedProperties: { private: { person: e.person, kind: e.kind, tripId: e.id || "app-" + Math.random().toString(36).slice(2, 10) } } };
    if (e.allDay) { b.start = { date: e.start }; b.end = { date: addDays(e.end, 1) }; b.reminders = { useDefault: true }; }
    else { b.start = { dateTime: localInput(e.startMs, e.startTz) + ":00", timeZone: e.startTz }; b.end = { dateTime: localInput(e.endMs, e.endTz) + ":00", timeZone: e.endTz };
      if (e.kind === "travel") b.reminders = { useDefault: false, overrides: [{ method: "popup", minutes: 1440 }, { method: "popup", minutes: 180 }] }; }
    // work-calendar invite: add or remove only the work address; keep every other guest
    const work = S.workEmail.toLowerCase();
    let guests = (existing?.attendees || []).filter(a => a.email?.toLowerCase() !== work);
    if (e.invite && work) guests = guests.concat({ email: S.workEmail });
    const had = (existing?.attendees || []).some(a => a.email?.toLowerCase() === work);
    if (work && (e.invite || had)) { b.attendees = guests; b.guestsCanModify = false; }
    return { body: b, notify: !!work && (e.invite !== had || (e.invite && !!existing)) };
  }

  // ── writes ────────────────────────────────────────────────────────────────
  // ── shared store: the family file in the repo, encrypted with the PIN-derived key. Anyone can read the
  //    (public) ciphertext; writing needs the editing key, which itself travels inside the encrypted file. ──
  const SH = C.share || {};
  const shared = { sha: null, salt: null, iter: 1000000, key: null, token: "" };
  const token = () => shared.token || pref.get("ghToken", "");
  const sharedReady = () => !!(SH.repo && S.pin);
  const b64enc = u8 => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  async function gh(method, body) {
    const url = `https://api.github.com/repos/${SH.repo}/contents/${SH.path}` + (method === "GET" ? `?ref=${encodeURIComponent(SH.branch)}` : "");
    const r = await fetch(url, { method, cache: "no-store", body: body && JSON.stringify(body),
      headers: { ...(token() ? { Authorization: "Bearer " + token() } : {}), Accept: "application/vnd.github+json", ...(body ? { "Content-Type": "application/json" } : {}) } });
    if (method === "GET" && r.status === 404) return null;
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const err = new Error(r.status === 401 || r.status === 403 ? "The family editing key isn't valid any more — add a fresh one in Settings." : (j.message || r.statusText)); err.status = r.status; throw err; }
    return j;
  }
  async function sharedKey(saltB64, iter) {
    if (shared.key && shared.salt === saltB64) return shared.key;
    shared.key = await deriveAes(S.pin, saltB64, iter); shared.salt = saltB64; shared.iter = iter; return shared.key;
  }
  async function readShared() { // → {events, sha}; also picks up the family editing key
    const f = await gh("GET");
    if (!f) return { events: (window.FAMILY_SEED?.events || []).slice(), sha: null };
    const box = JSON.parse(atob(f.content.replace(/\n/g, "")));
    const key = await sharedKey(box.salt, box.iter);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(box.iv), additionalData: new TextEncoder().encode(box.aad) }, key, b64(box.ct));
    const data = JSON.parse(new TextDecoder().decode(pt));
    if (data.token) shared.token = data.token;
    return { events: data.events, sha: f.sha };
  }
  async function loadShared() {
    const { events, sha } = await readShared();
    shared.sha = sha;
    S.events = occurrences(events.map(x => fromSeed(x, "shared")));
    S.wins = window.FAMILY_SEED?.wins || []; S.inProgress = window.FAMILY_SEED?.inProgress || [];
    S.mode = "shared";
    status(token() ? "Shared with the family · " + new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "View only — add the editing key in Settings", true);
    render();
  }
  /** read the latest, apply one change, write it back; on a clash with someone else's save, redo on theirs */
  async function mutate(change) {
    if (!token()) throw new Error("Saving for everyone isn't switched on yet — add the family editing key in Settings (once, on any device).");
    for (let attempt = 0; attempt < 4; attempt++) {
      const { events, sha } = await readShared();
      if (!shared.salt) { shared.salt = b64enc(crypto.getRandomValues(new Uint8Array(16))); shared.key = null; }
      const key = await sharedKey(shared.salt, shared.iter), iv = crypto.getRandomValues(new Uint8Array(12)), aad = "vishnoi-family-shared-v1";
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) }, key, new TextEncoder().encode(JSON.stringify({ events: change(events), token: token() }))));
      const box = { v: 1, kdf: "PBKDF2-SHA256", iter: shared.iter, salt: shared.salt, iv: b64enc(iv), aad, ct: b64enc(ct) };
      try { await gh("PUT", { message: "Family calendar update", content: btoa(JSON.stringify(box)), branch: SH.branch, ...(sha ? { sha } : {}) }); return loadShared(); }
      catch (err) { if (![409, 422].includes(err.status) || attempt === 3) throw err; }
    }
  }
  function toRaw(e, prev) {
    const x = { id: e.id || prev?.id || "app-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: e.title, person: e.person, kind: e.kind, allDay: e.allDay, location: e.location, notes: e.notes };
    if (prev?.yearly) x.recurrence = ["RRULE:FREQ=YEARLY"];
    if (prev?.invite || e.invite) x.invite = !!(e.invite || prev?.invite);
    if (e.allDay) Object.assign(x, { start: e.start, end: e.end });
    else Object.assign(x, { start: localInput(e.startMs, e.startTz), startTz: e.startTz, end: localInput(e.endMs, e.endTz), endTz: e.endTz });
    return x;
  }

  async function save(e, prev) {
    if (S.mode === "shared") { const x = toRaw(e, prev); return mutate(l => [...l.filter(y => y.id !== x.id), x]); }
    if (S.mode === "google" && (!prev || prev.src === "google")) {
      const { body, notify } = googleBody(e, prev);
      const q = "?sendUpdates=" + (notify ? "all" : "none");
      if (prev) await api(`/calendars/${encodeURIComponent(prev.calId)}/events/${prev.gid}${q}`, { method: "PATCH", body: JSON.stringify(body) });
      else { const cal = calFor(e.person, e.kind); if (!cal) throw new Error("No writable family calendar found — run sync.py once to create them.");
        await api(`/calendars/${encodeURIComponent(cal.id)}/events${q}`, { method: "POST", body: JSON.stringify(body) }); }
      return loadGoogle();
    }
    const l = local.all().filter(x => x.id !== prev?.id);
    const x = { id: e.id || "local-" + Date.now().toString(36), title: e.title, person: e.person, kind: e.kind, allDay: e.allDay, location: e.location, notes: e.notes };
    if (e.allDay) Object.assign(x, { start: e.start, end: e.end });
    else Object.assign(x, { start: localInput(e.startMs, e.startTz), startTz: e.startTz, end: localInput(e.endMs, e.endTz), endTz: e.endTz });
    l.push(x); local.save(l);
    S.mode === "google" ? loadGoogle() : (loadLocal(), render());
  }
  async function remove(prev) {
    if (S.mode === "shared") return mutate(l => l.filter(y => y.id !== prev.id));
    if (prev.src === "google") {
      await api(`/calendars/${encodeURIComponent(prev.calId)}/events/${prev.gid}?sendUpdates=${prev.invite ? "all" : "none"}`, { method: "DELETE" });
      return loadGoogle();
    }
    local.save(local.all().filter(x => x.id !== prev.id));
    S.mode === "google" ? loadGoogle() : (loadLocal(), render());
  }

  // ── rendering ─────────────────────────────────────────────────────────────
  const pc = p => `--pc: var(--p-${PEOPLE[p] ? p : "family"})`;
  const icon = (n, cls = "i") => `<svg class="${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const phone = matchMedia("(max-width: 760px)");
  let toastT = 0;
  /** a toast for things worth saying; quiet ones (background sync) only update the text */
  function status(t, quiet = false) {
    const el = $("#status"); el.textContent = t || ""; clearTimeout(toastT);
    el.classList.toggle("on", !!t && !quiet);
    if (t && !quiet) toastT = setTimeout(() => el.classList.remove("on"), 4500);
  }
  const monthLabel = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const dayLong = iso => fmtDate(iso, { weekday: "long", month: "long" });
  const shortTime = ms => new Date(ms).toLocaleTimeString("en-US", { timeZone: HOME, hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(/ ([AP])M/, (_, x) => x.toLowerCase());
  const plain = (e, p) => p && p !== "family" ? e.title.replace(new RegExp("^" + PEOPLE[p].name + " · "), "") : e.title;

  function whenText(e, long = false) {
    if (e.allDay) {
      if (e.start === e.end) return fmtDate(e.start);
      const n = daysBetween(e.start, e.end) + 1;
      return `${fmtDate(e.start)} – ${fmtDate(e.end)}` + (long ? ` · ${n} days` : "");
    }
    const a = `${fmtTime(e.startMs, e.startTz)} (${city(e.startTz)})`, b = `${fmtTime(e.endMs, e.endTz)} (${city(e.endTz)})`;
    return `${a} → ${b}`;
  }
  function countdown(iso) { const n = daysBetween(todayISO(), iso); return n === 0 ? "today" : n === 1 ? "tomorrow" : n < 0 ? "now" : `in ${n} days`; }

  // ── the side column: what matters this week, per person, and what's next ──
  function renderSide() {
    const t = todayISO();
    let alert = "";
    // first: is the whole family away (house empty, school days missed)?
    const trip = S.events.filter(e => e.person === "amrita" && e.kind === "travel" && e.allDay && e.end >= t).sort((a, b) => a.start.localeCompare(b.start))[0];
    const allAway = trip && [trip.start, trip.end].every(d => ["aayush", "ahana"].every(p => S.events.some(x => x.person === p && x.kind === "travel" && on(x, d))));
    if (allAway) {
      const missed = [];
      for (let d = trip.start; d <= trip.end; d = addDays(d, 1)) {
        const wd = new Date(d + "T12:00:00Z").getUTCDay();
        if (wd && wd < 6 && !S.events.some(x => x.person === "ahana" && x.kind === "school" && on(x, d))) missed.push(d);
      }
      alert = `<div class="alert"><h3>Family vacation <span class="count">${countdown(trip.start)}</span></h3>
        <div class="when">${fmtDate(trip.start)} – ${fmtDate(trip.end)} · ${esc(trip.location || "away")}</div>
        <ul><li>House empty — mail hold, plants, security.</li>
        ${missed.length ? `<li>Ahana misses <b>${missed.length} school day${missed.length > 1 ? "s" : ""}</b> (${fmtDate(missed[0])} – ${fmtDate(missed.at(-1))}) — tell the teacher.</li>` : ""}</ul></div>`;
    } else {
      const away = S.events.filter(e => e.person === "aayush" && e.kind === "travel" && e.allDay && e.end >= t).sort((a, b) => a.start.localeCompare(b.start))[0];
      if (away) {
        const school = S.events.filter(e => e.person === "ahana" && e.kind === "school" && e.allDay && e.start <= away.end && e.end >= away.start);
        alert = `<div class="alert"><h3>Home cover <span class="count">${countdown(away.start)}</span></h3>
          <div class="when">Aayush away ${fmtDate(away.start)} – ${fmtDate(away.end)}</div>
          <ul><li>${school.length ? `Overlaps ${esc(plain(school[0], "ahana"))} (from ${fmtDate(school[0].start)})` : "No school breaks overlap"}</li></ul></div>`;
      }
    }
    const people = Object.entries(PEOPLE).filter(([k]) => k !== "family").map(([k, p]) => {
      const mine = S.events.filter(e => e.person === k).sort((a, b) => sortKey(a) - sortKey(b));
      const cur = mine.find(e => on(e, t) && e.kind !== "school" && !e.yearly);
      const next = mine.find(e => span(e)[0] > t);
      const where = cur ? esc(plain(cur, k)) + (cur.allDay && cur.end > t ? ` · until ${fmtDate(cur.end)}` : "") : k === "aayush" && isAway(t) ? "Travelling" : "Home · Irvine";
      return `<div class="person" style="${pc(k)}"><span class="avatar">${esc(p.name[0])}</span><div><b>${esc(p.name)}</b><div class="where">${where}</div>
        <div class="next">${next ? `Next: ${esc(plain(next, k))} · ${countdown(span(next)[0])}` : "Nothing coming up yet"}</div></div></div>`;
    }).join("");
    const up = visible().filter(e => span(e)[0] >= t).sort((a, b) => sortKey(a) - sortKey(b)).slice(0, 6).map(e => {
      const d = span(e)[0];
      return `<button data-key="${esc(e.key)}" style="${pc(e.person)}"><span class="d"><b>${+d.slice(8)}</b><span>${new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}</span></span>
        <span><span class="t"><span class="dot"></span><span>${esc(e.title)}</span></span><span class="s">${e.allDay ? (e.start === e.end ? dowShort(d) : `${daysBetween(e.start, e.end) + 1} days`) : shortTime(e.startMs)} · ${countdown(d)}</span></span></button>`;
    }).join("");
    $("#now").innerHTML = `<section><span class="eyebrow">At a glance</span><div style="display:flex;flex-direction:column;gap:12px">${alert}<div class="people">${people}</div></div></section>
      ${up ? `<section><span class="eyebrow">Coming up</span><div class="up">${up}</div></section>` : ""}
      ${(() => { const hs = hols(t, addMonths(t, 14)).slice(0, 5); return hs.length ? `<section><span class="eyebrow">Holidays</span><div class="up hols">${hs.map(h =>
        `<div class="hl"><span class="d"><b>${+h.date.slice(8)}</b><span>${new Date(h.date + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}</span></span><span class="hicon" aria-hidden="true">${h.icon}</span><span><span class="t">${esc(h.name)}</span><span class="s">${countdown(h.date)}</span></span></div>`).join("")}</div></section>` : ""; })()}
      <div class="motto"><img src="crest.png" alt="" title="${esc(CREST)}"><div><div class="sa" lang="sa">प्रज्ञा · श्रम · स्नेह</div><div class="en">think wisely, work hard, care for one another</div></div></div>`;
  }

  function renderNav() {
    const title = { month: (() => { const [m, y] = monthLabel(S.cursor).split(" "); return `${m} <span>${y}</span>`; })(), agenda: "Coming up", ahana: "Ahana" }[S.view];
    $("#nav").innerHTML = `<h2>${title}</h2>` + (S.view === "month" ? `<button class="icon-btn" data-nav="-1" aria-label="Previous month">${icon("left")}</button>
      <button class="btn ghost sm" data-nav="0">Today</button><button class="icon-btn" data-nav="1" aria-label="Next month">${icon("right")}</button>` : "");
    $("#who").hidden = S.view === "ahana";
  }
  function renderWho() {
    $("#who").innerHTML = Object.entries(PEOPLE).map(([k, p]) =>
      `<button class="chip" style="${pc(k)}" data-person="${k}" aria-pressed="${S.shown.has(k)}"><span class="dot"></span>${esc(p.name)}</button>`).join("")
      + `<span class="sep" aria-hidden="true"></span>` + HOL_SETS.map(([k, ic, n]) => `<button class="chip" data-hol="${k}" aria-pressed="${S.hol.has(k)}" title="Show ${n} holidays"><span class="hi">${ic}</span>${n}</button>`).join("");
  }

  // ── holidays: a layer of icons, not events ──
  const HOL_SETS = [["hindu", "🪔", "Hindu"], ["us", "🇺🇸", "US"]];
  const hols = (a, b = a) => window.HOLIDAYS ? HOLIDAYS.between(a, b).filter(h => S.hol.has(h.kind)) : [];
  const holLabel = h => h.kind === "hindu" ? "Hindu festival" : h.note === "Federal holiday" ? "US federal holiday" : "US observance";
  const holRow = (h, withDate = true) => `<div class="row hrow">${withDate ? `<div class="dt"><b>${+h.date.slice(8)}</b><span>${dowShort(h.date)}</span></div>` : "<span></span>"}<span class="hicon" aria-hidden="true">${h.icon}</span>
      <div><div class="t">${esc(h.name)}</div><div class="sub"><span>${esc(holLabel(h))}${h.note && h.note !== "Federal holiday" ? " · " + esc(h.note) : ""}</span></div></div><span></span></div>`;

  /** one week's events as bars: clipped to the week, stacked into lanes (longest first) */
  function weekBars(ws, evs) {
    const we = addDays(ws, 6), lanes = [];
    const items = evs.filter(e => { const [a, b] = span(e); return a <= we && b >= ws; }).map(e => {
      const [a, b] = span(e), s = a < ws ? ws : a, t = b > we ? we : b;
      return { e, s, t, c0: daysBetween(ws, s), n: daysBetween(s, t) + 1, l: a < ws, r: b > we };
    }).sort((x, y) => x.c0 - y.c0 || y.n - x.n || sortKey(x.e) - sortKey(y.e));
    for (const it of items) { let l = lanes.findIndex(end => end < it.c0); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = it.c0 + it.n - 1; it.lane = l; }
    return { items, used: lanes.length };
  }
  function barHTML(it) {
    const e = it.e, timed = !e.allDay && it.n === 1;
    const cls = ["ev", timed && "timed", e.tbc && "tbc", it.l && "l", it.r && "r"].filter(Boolean).join(" ");
    return `<button class="${cls}" style="${pc(e.person)};grid-column:${it.c0 + 1} / span ${it.n};grid-row:${it.lane + 2}" data-key="${esc(e.key)}" data-from="${it.s}" data-to="${it.t}" title="${esc(e.title)}">`
      + (timed ? `<span class="dot"></span>` : "") + (!e.allDay && !it.l ? `<span class="tm">${shortTime(e.startMs)}</span>` : "") + `<span class="tx">${esc(e.title)}</span></button>`;
  }
  function renderMonth() {
    const first = S.cursor, start = addDays(first, -new Date(first + "T12:00:00Z").getUTCDay());
    const last = addDays(addMonths(first, 1), -1), weeks = Math.ceil((daysBetween(start, last) + 1) / 7);
    const evs = visible(), t = todayISO(), cap = phone.matches ? 5 : 4;
    if (!S.sel || S.sel.slice(0, 7) !== first.slice(0, 7)) S.sel = t.slice(0, 7) === first.slice(0, 7) ? t : first;
    let html = "";
    for (let w = 0; w < weeks; w++) {
      const ws = addDays(start, w * 7), { items, used } = weekBars(ws, evs), show = used <= cap ? used : cap - 1;
      let row = "";
      for (let i = 0; i < 7; i++) {
        const d = addDays(ws, i), away = S.shown.has("aayush") && isAway(d);
        const cls = ["day", d.slice(0, 7) !== first.slice(0, 7) && "out", d === t && "today", d === S.sel && "sel", away && "away"].filter(Boolean).join(" ");
        row += `<div class="${cls}" data-day="${d}" style="grid-column:${i + 1}"><button class="num" data-daypick="${d}" aria-label="${dayLong(d)}">${+d.slice(8)}</button>${(() => { const hs = hols(d); return hs.length
          ? `<span class="hol" title="${esc(hs.map(h => h.name).join(" · "))}">${hs.map(h => `<span class="hi" role="img" aria-label="${esc(h.name)}">${h.icon}</span>`).join("")}${hs.length === 1 ? `<span class="hn">${esc(hs[0].short || hs[0].name)}</span>` : ""}</span>`
          : away && (i === 0 || !isAway(addDays(d, -1))) ? icon("plane", "awaymark") : ""; })()}</div>`;
      }
      for (const it of items) if (it.lane < show) row += barHTML(it);
      if (used > show) for (let i = 0; i < 7; i++) {
        const k = items.filter(it => it.lane >= show && it.c0 <= i && i < it.c0 + it.n).length;
        if (k) row += `<button class="more" style="grid-column:${i + 1};grid-row:${show + 2}" data-dayopen="${addDays(ws, i)}">+${k} more</button>`;
      }
      html += `<div class="week" style="grid-template-rows:36px repeat(${cap}, var(--lane)) minmax(6px, 1fr)">${row}</div>`;
    }
    const sel = evs.filter(e => on(e, S.sel)).sort((a, b) => sortKey(a) - sortKey(b));
    $("#view").innerHTML = `<div class="month"><div class="dows">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(x => `<div>${x}</div>`).join("")}</div>${html}</div>
      <div class="legend"><span><span class="sw"></span>Shaded days: Aayush away</span><span>Double-click a day to add</span></div>
      <div class="daylist"><div class="dh"><h3>${dayLong(S.sel)}</h3><button type="button" class="btn ghost sm" data-add="${S.sel}">${icon("plus")}Add</button></div>
        ${sel.length || hols(S.sel).length ? `<div class="list">${hols(S.sel).map(h => holRow(h)).join("")}${sel.map(e => rowHTML(e, S.sel)).join("")}</div>` : `<div class="list empty" style="padding:22px">Nothing planned.</div>`}</div>`;
  }

  function rowHTML(e, day) {
    const p = PEOPLE[e.person] || PEOPLE.family, [a, b] = span(e), d = day || (e.allDay ? a : isoInTz(e.startMs, e.startTz)); // a flight is dated where it leaves
    const when = e.allDay ? (a === b ? "All day" : `${fmtDate(a)} – ${fmtDate(b)} · ${daysBetween(a, b) + 1} days`) : whenText(e);
    return `<button class="row" style="${pc(e.person)}" data-key="${esc(e.key)}">
      <div class="dt"><b>${+d.slice(8)}</b><span>${dowShort(d)}</span></div><span class="rail"></span>
      <div><div class="t">${esc(e.title)}${e.tbc ? '<span class="tag">TBC</span>' : ""}${e.invite ? '<span class="tag work">Work cal</span>' : ""}${e.src === "local" ? '<span class="tag">This device</span>' : ""}</div>
      <div class="sub"><span>${icon("clock")}${esc(when)}</span>${e.location ? `<span>${icon("pin")}${esc(e.location)}</span>` : ""}</div></div>
      <span class="who-name"><span class="dot"></span>${esc(p.name)}</span></button>`;
  }

  function renderAgenda() {
    const t = todayISO(), horizon = addMonths(t, 15);
    const evs = visible().filter(e => span(e)[1] >= t && span(e)[0] <= horizon).sort((a, b) => sortKey(a) - sortKey(b));
    if (!evs.length) { $("#view").innerHTML = emptyHTML(); return; }
    // holidays slot in by date, just ahead of that day's events
    const items = [...evs.map(e => ({ k: sortKey(e), d: span(e)[0], html: () => rowHTML(e) })),
      ...hols(t, horizon).map(h => ({ k: zoned(h.date + "T00:00", HOME) - 2, d: h.date, html: () => holRow(h) }))].sort((a, b) => a.k - b.k);
    const groups = [];
    for (const it of items) {
      const label = it.d < t ? "Happening now" : monthLabel(it.d);
      if (groups.at(-1)?.label !== label) groups.push({ label, rows: [] });
      groups.at(-1).rows.push(it.html());
    }
    $("#view").innerHTML = `<div class="agenda">${groups.map(g => `<h3>${g.label}</h3><div class="list">${g.rows.join("")}</div>`).join("")}</div>`;
  }

  function renderAhana() {
    const t = todayISO();
    const up = S.events.filter(e => e.person === "ahana" && span(e)[1] >= t).sort((a, b) => sortKey(a) - sortKey(b));
    const nx = up.find(e => span(e)[0] >= t);
    const n = e => daysBetween(t, span(e)[0]);
    const big = e => { const k = n(e); return `<div class="big">${k <= 0 ? "now" : k}<small>${k <= 0 ? "" : k === 1 ? "day" : "days"}</small></div>`; };
    const feature = nx ? `<div class="feature">${big(nx)}<div><span class="eyebrow">Next for Ahana</span><h2>${esc(plain(nx, "ahana"))}</h2><p>${esc(whenText(nx, true))}${nx.notes ? " · " + esc(nx.notes) : ""}</p></div></div>` : "";
    const rows = up.map(e => `<button class="row" style="${pc("ahana")}" data-key="${esc(e.key)}">${big(e)}<span class="rail"></span>
      <div><div class="t">${esc(plain(e, "ahana"))}${e.tbc ? '<span class="tag">TBC</span>' : ""}<span class="tag">${esc(KINDS[e.kind] || "Activity")}</span></div>
      <div class="sub"><span>${icon("clock")}${esc(whenText(e, true))}</span></div>${e.notes ? `<div class="note-l">${esc(e.notes)}</div>` : ""}</div><span></span></button>`).join("");
    const list = (arr, h, cls) => arr.length ? `<div class="card wins ${cls}"><span class="eyebrow">${h}</span><ul style="margin-top:8px">${arr.map(w => `<li>${esc(w.title)}</li>`).join("")}</ul></div>` : "";
    $("#view").innerHTML = `<div class="ahana">${feature}
      <div class="two-col">${list(S.wins.filter(w => w.person === "ahana"), "Wins so far", "")}${list(S.inProgress.filter(w => w.person === "ahana"), "Working on", "prog")}</div>
      <div><h3 class="sec-h">Milestones &amp; dates</h3>${rows ? `<div class="list">${rows}</div>` : emptyHTML("Nothing yet — add one and pick Ahana.")}</div>
      <p class="muted small">Praise the effort, not the rank. Add contest, bee and school dates as they're announced; anything marked TBC still needs confirming.</p></div>`;
  }
  function emptyHTML(msg) {
    return `<div class="list empty">${msg || (S.mode === "local" && !window.FAMILY_SEED ? "Enter the family PIN to see the calendar." : "Nothing to show for the people selected.")}</div>`;
  }

  const CREST = "The Vishnoi crest — Agra's marble dome · the Konark sun wheel (Odisha) · Bhopal, city of lakes · "
    + "California's golden poppy · at the heart, a diya over an open book: two IITians · German oak and California poppies "
    + "in the wreath · the compass star of the travellers · motto: प्रज्ञा · श्रम · स्नेह (Prajñā · Śrama · Sneha) — think wisely, work hard, care for one another.";

  function render() {
    document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-selected", b.dataset.view === S.view));
    renderNav(); renderWho(); renderSide();
    ({ month: renderMonth, agenda: renderAgenda, ahana: renderAhana })[S.view]();
  }
  phone.addEventListener?.("change", () => render());

  // ── dialogs ───────────────────────────────────────────────────────────────
  const dlg = $("#dlg"), body = $("#dlgBody");
  const tzList = ["America/Los_Angeles", "America/Denver", "America/Chicago", "America/New_York", "Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Perth", "Asia/Tokyo", "Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Berlin", "Europe/Rome", "Pacific/Auckland"];
  const tzSelect = (name, v) => `<select name="${name}">${[...new Set([v, ...tzList])].map(z => `<option ${z === v ? "selected" : ""}>${z}</option>`).join("")}</select>`;
  const canWrite = e => !e || e.src !== "google" || e.canEdit;

  function openEvent(e, dayISO) {
    const isNew = !e, d = dayISO || todayISO();
    e = e || { person: S.shown.size === 1 ? [...S.shown][0] : "family", kind: "activity", allDay: true, start: d, end: d, title: "", location: "", notes: "", invite: false };
    const ro = !canWrite(e) || (e.src === "seed" && S.mode !== "shared");
    const sMs = e.allDay ? zoned(e.start + "T09:00", HOME) : e.startMs, eMs = e.allDay ? sMs + 36e5 : e.endMs;
    body.innerHTML = `<h2>${isNew ? "New event" : ro ? esc(e.title) : "Edit event"}</h2>
      ${ro ? `<div class="note">${e.src === "seed" ? "From the family file — read-only on this device." : "Read-only calendar."}</div>` : ""}
      ${S.mode === "local" && !ro ? `<div class="note">Saved on this device only. Open the family link to save it for everyone.</div>` : ""}
      <fieldset ${ro ? "disabled" : ""} style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:14px;min-width:0">
      <input type="text" class="title-in" name="title" required value="${esc(e.title)}" placeholder="What’s happening?" aria-label="Title">
      <div class="field"><span>Who</span><div class="seg" role="group" aria-label="Who">${Object.entries(PEOPLE).map(([k, p]) => `<button type="button" class="chip" style="${pc(k)}" data-pick-person="${k}" aria-pressed="${e.person === k}"><span class="dot"></span>${esc(p.name)}</button>`).join("")}</div></div>
      <div class="field"><span>Type</span><div class="seg" role="group" aria-label="Type">${Object.entries(KINDS).map(([k, l]) => `<button type="button" class="chip" data-pick-kind="${k}" aria-pressed="${e.kind === k}">${l}</button>`).join("")}</div></div>
      <label class="check"><input type="checkbox" name="allDay" ${e.allDay ? "checked" : ""}> All day</label>
      <div class="two" data-allday ${e.allDay ? "" : "hidden"}><label>First day<input type="date" name="start" value="${e.allDay ? e.start : isoInTz(sMs, HOME)}"></label><label>Last day<input type="date" name="end" value="${e.allDay ? e.end : isoInTz(eMs, HOME)}"></label></div>
      <div data-timed ${e.allDay ? "hidden" : ""} style="display:flex;flex-direction:column;gap:10px">
        <div class="two"><label>Starts (local time there)<input type="datetime-local" name="startLocal" value="${localInput(sMs, e.startTz || HOME)}"></label><label>Time zone${tzSelect("startTz", e.startTz || HOME)}</label></div>
        <div class="two"><label>Ends (local time there)<input type="datetime-local" name="endLocal" value="${localInput(eMs, e.endTz || HOME)}"></label><label>Time zone${tzSelect("endTz", e.endTz || HOME)}</label></div>
      </div>
      <label>Where<input type="text" name="location" value="${esc(e.location)}" placeholder="City, venue or airport"></label>
      <label>Notes<textarea name="notes">${esc(e.notes)}</textarea></label>
      ${S.mode === "google" ? `<label class="check"><input type="checkbox" name="invite" ${e.invite ? "checked" : ""} ${S.workEmail ? "" : "disabled"}> Send to work calendar ${S.workEmail ? `<span class="muted small">(${esc(S.workEmail)})</span>` : `<span class="muted small">— set the address in Settings</span>`}</label>` : ""}
      </fieldset>
      ${!isNew && e.recurring ? `<div class="note">Repeating event — this edits only this date.</div>` : ""}
      <div class="acts">${!isNew && !ro ? `<button type="button" class="btn danger sm left" data-del>Delete</button>` : ""}
        <button value="cancel" class="btn ghost sm" formnovalidate>${ro ? "Close" : "Cancel"}</button>${ro ? "" : `<button type="button" class="btn primary sm" data-save>Save</button>`}</div>`;
    const f = body, st = { person: e.person, kind: e.kind };
    f.querySelectorAll("[data-pick-person]").forEach(b => b.onclick = () => { st.person = b.dataset.pickPerson; f.querySelectorAll("[data-pick-person]").forEach(x => x.setAttribute("aria-pressed", x === b)); });
    f.querySelectorAll("[data-pick-kind]").forEach(b => b.onclick = () => { st.kind = b.dataset.pickKind; f.querySelectorAll("[data-pick-kind]").forEach(x => x.setAttribute("aria-pressed", x === b)); });
    f.elements.allDay.onchange = () => { f.querySelector("[data-allday]").hidden = !f.elements.allDay.checked; f.querySelector("[data-timed]").hidden = f.elements.allDay.checked; };
    f.elements.start.onchange = () => { if (f.elements.end.value < f.elements.start.value) f.elements.end.value = f.elements.start.value; };
    const del = f.querySelector("[data-del]");
    if (del) del.onclick = async () => {
      if (!confirm(`Delete “${e.title}”${e.src === "google" ? " from the shared Google calendar (Amrita will see it go)" : ""}?`)) return;
      try { await remove(e); dlg.close(); } catch (err) { alert(err.message); }
    };
    const sv = f.querySelector("[data-save]");
    if (sv) sv.onclick = async () => {
      const v = f.elements, n = { id: e.id, person: st.person, kind: st.kind, title: v.title.value.trim(), allDay: v.allDay.checked, location: v.location.value.trim(), notes: v.notes.value.trim(), invite: !!v.invite?.checked };
      if (!n.title) return v.title.focus();
      if (n.allDay) { n.start = v.start.value; n.end = v.end.value || v.start.value; if (n.end < n.start) return alert("The last day is before the first day."); }
      else { n.startTz = v.startTz.value; n.endTz = v.endTz.value; n.startMs = zoned(v.startLocal.value, n.startTz); n.endMs = zoned(v.endLocal.value, n.endTz);
        if (!(n.endMs > n.startMs)) return alert(`It ends before it starts: ${fmtTime(n.startMs, "UTC")} → ${fmtTime(n.endMs, "UTC")} UTC. Check the time zones.`); }
      sv.disabled = true; sv.textContent = "Saving…";
      try { await save(n, isNew ? null : e); dlg.close(); } catch (err) { alert(err.message); sv.disabled = false; sv.textContent = "Save"; }
    };
    dlg.showModal(); if (!ro) f.elements.title.focus();
  }

  function openDay(d) {
    const evs = visible().filter(e => on(e, d)).sort((a, b) => sortKey(a) - sortKey(b));
    body.innerHTML = `<h2>${fmtDate(d, { weekday: "long", month: "long", year: "numeric" })}</h2>${evs.length || hols(d).length ? `<div class="list">${hols(d).map(h => holRow(h)).join("")}${evs.map(e => rowHTML(e, d)).join("")}</div>` : `<p class="muted">Nothing planned.</p>`}
      <div class="acts"><button value="close" class="btn ghost sm">Close</button><button type="button" class="btn primary sm" data-add="${d}">${icon("plus")}Add on this day</button></div>`;
    dlg.showModal();
  }

  const SWATCH = { ivory: ["#FAF8F4", "#9A7434", "#3A5F95", "#A64462"], heritage: ["#FBF6EF", "#7A2236", "#2A4372", "#A86A08"],
    slate: ["#F5F7F9", "#2F4A6B", "#2F64A0", "#33775A"], midnight: ["#111520", "#D7B36E", "#8DB0E6", "#E79AB3"] };
  function openSettings() {
    const extra = pref.get("extraCals", {});
    const others = S.cals.filter(c => !C.calendars[c.summary]), cur = document.documentElement.dataset.theme;
    body.innerHTML = `<h2>Settings</h2>
      <div class="set-sec" style="border:0;padding:0"><h3>Appearance</h3><div class="themes" role="group" aria-label="Theme">${THEMES.map(t => `<button type="button" data-theme-pick="${t}" aria-pressed="${t === cur}">
        <span class="sw">${SWATCH[t].map(c => `<i style="background:${c}"></i>`).join("")}</span>${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div></div>
      <div class="set-sec"><h3>Family editing</h3><p class="muted small">${token() ? "On — everyone with the PIN can add and change events." : "Off — paste the family editing key once (a GitHub token for this repo only) and everyone with the PIN can edit."}</p>
        <label>Family editing key<input type="password" name="ghtoken" value="${esc(token())}" autocomplete="off" placeholder="github_pat_…"></label>
        <div><button type="button" class="btn ghost sm" data-forget>Lock this device</button></div></div>
      <div class="set-sec"><h3>Work calendar</h3><label>Address for invites <span class="muted small" style="font-weight:400">Events marked “Send to work calendar” go here. Stored on this device only.</span>
        <input type="email" name="work" value="${esc(S.workEmail)}" placeholder="you@company.com"></label></div>
      ${S.mode === "google" ? `<div class="set-sec"><h3>More Google calendars</h3><p class="muted small">e.g. Amrita's own calendar, once she shares it with you.</p>
        ${others.map(c => `<label class="check" style="justify-content:space-between"><span>${esc(c.summaryOverride || c.summary)}</span>
        <select data-cal="${esc(c.id)}" style="width:auto"><option value="">Hidden</option>${Object.entries(PEOPLE).map(([k, p]) => `<option value="${k}" ${extra[c.id] === k ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>`).join("") || '<p class="muted small">None.</p>'}</div>` : ""}
      <div class="set-sec"><h3>Files</h3><div class="seg"><button type="button" class="btn ghost sm" data-export>Export .ics (people shown)</button>
        <button type="button" class="btn ghost sm" data-import>Import .ics</button></div>
        <p class="muted small">Import brings in an exported calendar (e.g. Amrita's).</p></div>
      <div class="set-sec"><h3>The crest</h3><p class="muted small">${esc(CREST.replace(/^The Vishnoi crest — /, ""))}</p></div>
      <div class="acts"><button value="close" class="btn ghost sm">Close</button><button type="button" class="btn primary sm" data-save-settings>Save</button></div>`;
    body.querySelector("[data-save-settings]").onclick = () => {
      S.workEmail = body.querySelector("[name=work]").value.trim(); pref.set("workEmail", S.workEmail);
      const tk = body.querySelector("[name=ghtoken]").value.trim(), had = token();
      if (tk !== had) { pref.set("ghToken", tk); shared.token = tk;
        if (tk && S.mode === "shared") { dlg.close(); status("Saving the editing key for the family…"); return mutate(l => l).then(() => status("Editing switched on for everyone with the PIN ✓")).catch(err => status(err.message)); } }
      const ex = {}; body.querySelectorAll("[data-cal]").forEach(s => { if (s.value) ex[s.dataset.cal] = s.value; }); pref.set("extraCals", ex);
      dlg.close(); S.mode === "google" ? loadGoogle() : render();
    };
    body.querySelector("[data-export]").onclick = exportICS;
    body.querySelector("[data-forget]").onclick = () => { ["pin", "ghToken"].forEach(k => pref.set(k, "")); location.reload(); };
    body.querySelector("[data-import]").onclick = () => $("#icsFile").click();
    dlg.showModal();
  }

  // ── .ics ──────────────────────────────────────────────────────────────────
  function exportICS() {
    const z = ms => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z", icsEsc = s => String(s).replace(/([\\;,])/g, "\\$1").replace(/\n/g, "\\n");
    const seen = new Set(), L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vishnoi Family//Calendar//EN", "X-WR-CALNAME:Vishnoi Family"];
    for (const e of visible()) {
      const uid = (e.id || e.key).replace(/:\d{4}$/, ""); if (e.yearly && seen.has(uid)) continue; seen.add(uid);
      L.push("BEGIN:VEVENT", `UID:${uid}@vishnoi-family`, `DTSTAMP:${z(Date.now())}`, `SUMMARY:${icsEsc(e.title)}`);
      if (e.allDay) L.push(`DTSTART;VALUE=DATE:${e.start.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(e.end, 1).replace(/-/g, "")}`);
      else L.push(`DTSTART:${z(e.startMs)}`, `DTEND:${z(e.endMs)}`, "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", "TRIGGER:-PT24H", "END:VALARM", "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", "TRIGGER:-PT3H", "END:VALARM");
      if (e.yearly) L.push("RRULE:FREQ=YEARLY");
      if (e.location) L.push(`LOCATION:${icsEsc(e.location)}`);
      if (e.notes) L.push(`DESCRIPTION:${icsEsc(e.notes)}`);
      L.push("END:VEVENT");
    }
    L.push("END:VCALENDAR");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([L.join("\r\n") + "\r\n"], { type: "text/calendar" }));
    a.download = "vishnoi-family.ics"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function parseICS(text) {
    const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/), out = []; let cur = null;
    const un = s => s.replace(/\\n/gi, "\n").replace(/\\([\\;,])/g, "$1");
    for (const ln of lines) {
      if (ln === "BEGIN:VEVENT") cur = {}; else if (ln === "END:VEVENT") { if (cur?.start) out.push(cur); cur = null; }
      else if (cur) {
        const i = ln.indexOf(":"); if (i < 0) continue;
        const [name, ...params] = ln.slice(0, i).split(";"), val = ln.slice(i + 1), P = Object.fromEntries(params.map(p => p.split("=")));
        if (name === "SUMMARY") cur.title = un(val); else if (name === "LOCATION") cur.location = un(val); else if (name === "DESCRIPTION") cur.notes = un(val);
        else if (name === "UID") cur.id = "ics-" + val.replace(/[^\w-]/g, "").slice(0, 40);
        else if (name === "DTSTART" || name === "DTEND") {
          const k = name === "DTSTART" ? "start" : "end";
          if (P.VALUE === "DATE" || /^\d{8}$/.test(val)) { cur.allDay = true; cur[k] = `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}`; }
          else { const local = `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}T${val.slice(9, 11)}:${val.slice(11, 13)}`;
            const tz = val.endsWith("Z") ? "UTC" : P.TZID || HOME; cur.allDay = false; cur[k] = local; cur[k + "Tz"] = tz === "UTC" ? HOME : tz;
            if (tz === "UTC") cur[k] = localInput(Date.parse(local + ":00Z"), HOME); }
        }
      }
    }
    return out.map(x => { if (x.allDay) x.end = x.end ? addDays(x.end, -1) : x.start; else if (!x.end) { x.end = x.start; x.endTz = x.startTz; } return x; });
  }
  $("#icsFile").onchange = async ev => {
    const file = ev.target.files[0]; ev.target.value = ""; if (!file) return;
    const items = parseICS(await file.text());
    const who = prompt(`${items.length} events found. Whose are they? (${Object.keys(PEOPLE).join(" / ")})`, "amrita");
    if (!who || !PEOPLE[who]) return;
    const evs = items.map(x => fromSeed({ ...x, person: who, kind: x.allDay === false ? "travel" : "activity" }, "local"));
    if (S.mode === "google" && !confirm(`Add ${evs.length} events to the shared “Vishnoi Family” Google calendar?`)) return;
    status(`Importing ${evs.length}…`);
    try { for (const e of evs) await save({ ...e, id: null }, null); status(`Imported ${evs.length}`); } catch (err) { alert(err.message); }
  };

  // ── wiring: every action works by tap and by keyboard ─────────────────────
  const pickDay = d => { if (phone.matches) { S.sel = d; render(); } else openDay(d); };
  document.addEventListener("click", ev => {
    const t = ev.target.closest("button");
    if (!t) { const day = ev.target.closest(".day"); if (day && phone.matches) pickDay(day.dataset.day); return; }
    const key = t.dataset.key, ds = t.dataset;
    if (key) { if (dlg.open) dlg.close(); openEvent(S.events.find(e => e.key === key)); }
    else if (ds.add) { if (dlg.open) dlg.close(); openEvent(null, ds.add); }
    else if (ds.dayopen) openDay(ds.dayopen);
    else if (ds.daypick) pickDay(ds.daypick);
    else if (ds.nav) { S.cursor = ds.nav === "0" ? firstOfMonth(todayISO()) : addMonths(S.cursor, +ds.nav); if (ds.nav === "0") S.sel = todayISO(); render(); }
    else if (ds.view) { S.view = ds.view; pref.set("view", S.view); render(); }
    else if (ds.hol) { S.hol.has(ds.hol) ? S.hol.delete(ds.hol) : S.hol.add(ds.hol); pref.set("hol", [...S.hol]); render(); }
    else if (ds.person && !t.closest("dialog")) { S.shown.has(ds.person) ? S.shown.delete(ds.person) : S.shown.add(ds.person); if (!S.shown.size) S.shown.add(ds.person); pref.set("shown", [...S.shown]); render(); }
    else if (ds.themePick) setTheme(ds.themePick);
  });
  document.addEventListener("dblclick", ev => { const d = ev.target.closest(".day"); if (d && !ev.target.closest("button")) openEvent(null, d.dataset.day); });
  document.addEventListener("keydown", ev => {
    if (dlg.open || /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName) || ev.metaKey || ev.ctrlKey) return;
    if (ev.key === "ArrowLeft" && S.view === "month") { S.cursor = addMonths(S.cursor, -1); render(); }
    else if (ev.key === "ArrowRight" && S.view === "month") { S.cursor = addMonths(S.cursor, 1); render(); }
    else if (ev.key === "t") { S.cursor = firstOfMonth(todayISO()); S.sel = todayISO(); render(); }
    else if (ev.key === "n") { ev.preventDefault(); openEvent(null); }
    else if (["1", "2", "3"].includes(ev.key)) { S.view = ["month", "agenda", "ahana"][+ev.key - 1]; pref.set("view", S.view); render(); }
  });
  $("#addBtn").onclick = () => openEvent(null);
  $("#settingsBtn").onclick = openSettings;
  $("#signin").onclick = () => S.token ? loadGoogle() : tokenClient?.requestAccessToken({ prompt: "consent" });

  function setTheme(t) { document.documentElement.dataset.theme = t; pref.set("theme", t); document.querySelectorAll("[data-theme-pick]").forEach(b => b.setAttribute("aria-pressed", b.dataset.themePick === t));
    document.querySelector("meta[name=theme-color]")?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()); }
  const THEMES = ["ivory", "heritage", "slate", "midnight"];
  { const t = pref.get("theme"); setTheme(THEMES.includes(t) ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "midnight" : "ivory"); }

  // ── built-in family data, encrypted: the repo is public, so it ships as ciphertext and opens
  //    with the family passphrase (remembered on this device if asked). ─────────────────────
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function deriveAes(phrase, saltB64, iter) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(phrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(saltB64), iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function decryptSeed(box, phrase) {
    const key = await deriveAes(phrase, box.salt, box.iter);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(box.iv), additionalData: new TextEncoder().encode(box.aad) }, key, b64(box.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  function useSeed(seed) {
    window.FAMILY_SEED = seed; loadLocal(); render();
    if (sharedReady()) loadShared().catch(err => status("Couldn't reach the shared calendar: " + err.message));
  }
  async function unlockFlow() {
    if (window.FAMILY_SEED) return; // local preview build
    if (!crypto?.subtle) return;
    let box; try { const r = await fetch("family-data.enc.json", { cache: "no-cache" }); if (!r.ok) return; box = await r.json(); } catch { return; }
    const saved = pref.get("pin", "");
    if (saved) { try { const seed = await decryptSeed(box, saved); S.pin = saved; return useSeed(seed); } catch { pref.set("pin", ""); } }
    body.innerHTML = `<div class="pin"><img src="crest.png" alt="" class="pin-crest"><h2>The Vishnoi Family</h2><p class="muted small">Enter the family PIN</p>
      <input class="pin-in" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" aria-label="Family PIN">
      <label class="check" style="justify-content:center"><input type="checkbox" name="remember" checked> Remember on this device</label>
      <p class="small" data-err hidden style="color:#DC2626">That PIN didn't open it.</p>
      <p class="muted small">The PIN keeps casual visitors out — it isn't strong security.</p>
      <button type="button" class="btn" data-unlock style="justify-content:center">Open</button></div>`;
    const go = async () => {
      const btn = body.querySelector("[data-unlock]"), pin = body.elements.pin.value.replace(/\D/g, "");
      if (!pin) return;
      btn.disabled = true; btn.textContent = "Opening…";
      try { const seed = await decryptSeed(box, pin); S.pin = pin; if (body.elements.remember.checked) pref.set("pin", pin); dlg.close(); useSeed(seed); }
      catch { body.querySelector("[data-err]").hidden = false; body.elements.pin.value = ""; body.elements.pin.focus(); btn.disabled = false; btn.textContent = "Open"; }
    };
    body.querySelector("[data-unlock]").onclick = go;
    body.elements.pin.oninput = () => { if (body.elements.pin.value.replace(/\D/g, "").length === 4) go(); };
    body.elements.pin.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); go(); } };
    dlg.oncancel = e => e.preventDefault(); // the PIN screen can't be dismissed with Esc
    dlg.showModal(); body.elements.pin.focus();
  }

  loadLocal();
  status(C.googleClientId ? "" : window.FAMILY_SEED ? "Preview · local data" : "", true);
  render();
  initGoogle();
  unlockFlow();
  const refresh = () => { if (S.mode === "shared" && !dlg.open && !document.hidden) loadShared().catch(() => {}); };
  setInterval(refresh, 90000); document.addEventListener("visibilitychange", refresh);
  window.__vfc = { S, zoned, span, parseICS, decryptSeed }; // for tests
})();
