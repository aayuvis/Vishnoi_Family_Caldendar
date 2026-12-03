/* Vishnoi Family Calendar — one shared view of Aayush's travel, Amrita's calendar and Ahana's milestones.
   Data lives in Google Calendar (shared: both parents can edit). Without sign-in it shows the
   local seed (family-data.js, never committed) plus anything added on this device. */
(() => {
  "use strict";
  const C = window.FAMILY_CONFIG, HOME = C.homeTz, PEOPLE = C.people;
  const KINDS = { travel: "✈️ Travel", activity: "🎯 Activity", milestone: "🏆 Milestone", deadline: "⏰ Deadline", school: "🏫 School" };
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
  const sortKey = e => e.allDay ? Date.parse(e.start + "T00:00:00Z") - 864e5 : e.startMs;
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
    if (!r.ok) { const err = new Error(r.status === 401 || r.status === 403 ? "The family editing key isn't valid any more — add a fresh one in ⚙️ Settings." : (j.message || r.statusText)); err.status = r.status; throw err; }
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
    status(token() ? "Shared with the family · " + new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "View only — add the editing key in ⚙️ Settings");
    render();
  }
  /** read the latest, apply one change, write it back; on a clash with someone else's save, redo on theirs */
  async function mutate(change) {
    if (!token()) throw new Error("Saving for everyone isn't switched on yet — add the family editing key in ⚙️ Settings (once, on any device).");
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
  const pc = p => `--pc: var(--p-${p})`;
  function status(t) { $("#status").textContent = t || ""; }

  function whenText(e, long = false) {
    if (e.allDay) {
      if (e.start === e.end) return fmtDate(e.start);
      const n = daysBetween(e.start, e.end) + 1;
      return `${fmtDate(e.start)} – ${fmtDate(e.end)}` + (long ? ` · ${n} days` : "");
    }
    const a = `${fmtTime(e.startMs, e.startTz)} (${city(e.startTz)})`, b = `${fmtTime(e.endMs, e.endTz)} (${city(e.endTz)})`;
    return `${a} → ${b}`;
  }

  function renderNow() {
    const t = todayISO(), out = [];
    for (const [k, p] of Object.entries(PEOPLE)) {
      if (k === "family") continue;
      const mine = S.events.filter(e => e.person === k).sort((a, b) => sortKey(a) - sortKey(b));
      const cur = mine.find(e => on(e, t) && e.kind !== "school" && !e.yearly);
      const next = mine.find(e => span(e)[0] > t);
      const where = cur ? `${esc(cur.title)}` + (cur.allDay && cur.end > t ? ` · until ${fmtDate(cur.end)}` : "") : (k === "aayush" && isAway(t) ? "Travelling" : "Home · Irvine");
      const nextTxt = next ? `Next: <b>${esc(next.title)}</b> <span class="count">${countdown(span(next)[0])}</span>` : `<span class="muted">Nothing coming up yet</span>`;
      out.push(`<div class="card" style="${pc(k)}"><div class="who-line"><span>${p.emoji}</span><b>${esc(p.name)}</b></div>
        <div class="where">${where}</div><div class="next">${nextTxt}</div></div>`);
    }
    // the "so what" — first: is the whole family away (house empty, school days missed)?
    const trip = S.events.filter(e => e.person === "amrita" && e.kind === "travel" && e.allDay && e.end >= t).sort((a, b) => a.start.localeCompare(b.start))[0];
    const allAway = trip && [trip.start, trip.end].every(d => ["aayush", "ahana"].every(p => S.events.some(x => x.person === p && x.kind === "travel" && on(x, d))));
    if (allAway) {
      let missed = [];
      for (let d = trip.start; d <= trip.end; d = addDays(d, 1)) {
        const wd = new Date(d + "T12:00:00Z").getUTCDay();
        if (wd && wd < 6 && !S.events.some(x => x.person === "ahana" && x.kind === "school" && on(x, d))) missed.push(d);
      }
      out.push(`<div class="card" style="${pc("family")}"><div class="who-line"><span>🇦🇺</span><b>Family vacation</b></div>
        <div class="where">All away ${fmtDate(trip.start)} – ${fmtDate(trip.end)} <span class="count">${countdown(trip.start)}</span></div>
        <div class="next">House empty — mail, plants, security.${missed.length ? ` Ahana misses <b>${missed.length} school day${missed.length > 1 ? "s" : ""}</b> (${fmtDate(missed[0])} – ${fmtDate(missed.at(-1))}): tell the teacher.` : ""}</div></div>`);
      $("#now").innerHTML = out.join(""); return;
    }
    // otherwise: who's solo-parenting when
    const away = S.events.filter(e => e.person === "aayush" && e.kind === "travel" && e.allDay && e.end >= t).sort((a, b) => a.start.localeCompare(b.start))[0];
    if (away) {
      const school = S.events.filter(e => e.person === "ahana" && e.kind === "school" && e.allDay && e.start <= away.end && e.end >= away.start);
      out.push(`<div class="card" style="${pc("family")}"><div class="who-line"><span>🏠</span><b>Home cover</b></div>
        <div class="where">Aayush away ${fmtDate(away.start)} – ${fmtDate(away.end)}</div>
        <div class="next">${school.length ? `Overlaps <b>${esc(school[0].title.replace(/^Ahana · /, ""))}</b> (${fmtDate(school[0].start)} on)` : "No school breaks overlap"}</div></div>`);
    }
    $("#now").innerHTML = out.join("");
  }
  function countdown(iso) { const n = daysBetween(todayISO(), iso); return n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`; }

  function renderWho() {
    $("#who").innerHTML = Object.entries(PEOPLE).map(([k, p]) =>
      `<button class="chip" style="${pc(k)}" data-person="${k}" aria-pressed="${S.shown.has(k)}">${p.emoji} ${esc(p.name)}</button>`).join("");
  }

  function renderMonth() {
    const first = S.cursor, start = addDays(first, -new Date(first + "T12:00:00Z").getUTCDay());
    const label = new Date(first + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    const evs = visible().sort((a, b) => sortKey(a) - sortKey(b)), t = todayISO();
    let cells = "";
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i), here = evs.filter(e => on(e, d));
      const cls = ["day", d.slice(0, 7) !== first.slice(0, 7) && "out", d === t && "today", S.shown.has("aayush") && isAway(d) && "away"].filter(Boolean).join(" ");
      const chips = here.slice(0, 3).map(e => `<button class="ev${e.tbc ? " tbc" : ""}" style="${pc(e.person)}" data-key="${esc(e.key)}" title="${esc(e.title)}">${esc(e.title)}</button>`).join("");
      cells += `<div class="${cls}" data-day="${d}"><button class="num" data-add="${d}" aria-label="${fmtDate(d)} — add event">${+d.slice(8)}</button>${chips}${here.length > 3 ? `<button class="more" data-dayopen="${d}">+${here.length - 3} more</button>` : ""}</div>`;
      if (i === 34 && addDays(start, 35).slice(0, 7) !== first.slice(0, 7)) break;
    }
    $("#view").innerHTML = `<div class="mhead"><button class="icon-btn" data-nav="-1" aria-label="Previous month">‹</button><h2>${label}</h2>
      <button class="icon-btn" data-nav="1" aria-label="Next month">›</button><button class="btn ghost sm" data-nav="0">Today</button>
      <span class="grow"></span><span class="muted small">✈ shading = Aayush away</span></div>
      <div class="grid">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(x => `<div class="dow">${x}</div>`).join("")}${cells}</div>`;
  }

  function rowHTML(e) {
    const p = PEOPLE[e.person] || PEOPLE.family;
    return `<button class="row" style="${pc(e.person)}" data-key="${esc(e.key)}">
      <div class="when">${e.allDay ? (e.start === e.end ? fmtDate(e.start) : `${fmtDate(e.start)} –<br>${fmtDate(e.end)}`) : fmtTime(e.startMs, HOME)}</div>
      <div><div class="t">${p.emoji} ${esc(e.title)}${e.tbc ? '<span class="tag">TBC</span>' : ""}${e.invite ? '<span class="tag work">📤 work</span>' : ""}${e.src === "local" ? '<span class="tag">this device</span>' : ""}</div>
      <div class="sub">${e.allDay ? "" : esc(whenText(e)) + "<br>"}${esc(e.location)}</div></div></button>`;
  }

  function renderAgenda() {
    const t = todayISO(), horizon = addMonths(t, 15);
    const evs = visible().filter(e => span(e)[1] >= t && span(e)[0] <= horizon).sort((a, b) => sortKey(a) - sortKey(b));
    if (!evs.length) { $("#view").innerHTML = emptyHTML(); return; }
    let html = "", month = "";
    for (const e of evs) {
      const m = new Date((e.allDay ? e.start : isoInTz(e.startMs, HOME)) + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
      const label = span(e)[0] < t ? "Now" : m;
      if (label !== month) { html += `<h3>${label}</h3>`; month = label; }
      html += rowHTML(e);
    }
    $("#view").innerHTML = `<div class="agenda">${html}</div>`;
  }

  function renderAhana() {
    const t = todayISO();
    const up = S.events.filter(e => e.person === "ahana" && span(e)[1] >= t).sort((a, b) => sortKey(a) - sortKey(b));
    const miles = up.map(e => { const n = daysBetween(t, span(e)[0]);
      return `<button class="row" style="${pc("ahana")}" data-key="${esc(e.key)}"><div class="mile"><div class="big">${n <= 0 ? "now" : n}<small>${n <= 0 ? "" : n === 1 ? "day" : "days"}</small></div></div>
        <div><div class="t">${KINDS[e.kind]?.split(" ")[0] || "🎯"} ${esc(e.title.replace(/^Ahana · /, ""))}</div><div class="sub">${esc(whenText(e))}${e.notes ? "<br>" + esc(e.notes) : ""}</div></div></button>`; }).join("");
    const list = (arr, h) => arr.length ? `<div class="card wins"><h3>${h}</h3><ul>${arr.map(w => `<li>${esc(w.icon || "⭐")} ${esc(w.title)}</li>`).join("")}</ul></div>` : "";
    $("#view").innerHTML = `<div class="ahana"><div><h2 style="margin-bottom:10px">Coming up for Ahana</h2>${miles || emptyHTML("Nothing yet — tap ＋ Add and pick Ahana.")}</div>
      <div style="display:flex;flex-direction:column;gap:12px">${list(S.wins.filter(w => w.person === "ahana"), "🏅 Wins so far")}${list(S.inProgress.filter(w => w.person === "ahana"), "🌱 Working on")}
      <div class="card small muted">Praise the effort, not the rank. Add contest, bee and school dates as they're announced; anything marked <span class="tag">TBC</span> still needs confirming.</div></div></div>`;
  }
  function emptyHTML(msg) {
    return `<div class="empty card">${msg || (S.mode === "local" && !window.FAMILY_SEED ? "Sign in with Google to see the family calendars." : "Nothing to show for the people selected.")}</div>`;
  }

  // ── hero: crest + photos. Photos come from the private preview or are added on this device. ──
  const photos = () => [...(window.FAMILY_SEED?.photos || []), ...pref.get("photos", [])];
  let photoIx = 0, photoTimer = null;
  const CREST = "The Vishnoi crest — Agra's marble dome · the Konark sun wheel (Odisha) · Bhopal, city of lakes · "
    + "California's golden poppy · at the heart, a diya over an open book: two IITians · German oak and California poppies "
    + "in the wreath · the compass star of the travellers · motto: प्रज्ञा · श्रम · स्नेह (Prajñā · Śrama · Sneha) — think wisely, work hard, care for one another.";
  function renderHero() {
    const ph = photos(), el = $("#hero");
    el.classList.toggle("nophoto", !ph.length);
    // a photo is a data URL, or {src, pos} where pos is the CSS focus that keeps everyone in frame
    el.innerHTML = `<div class="frame">` + ph.map((p, i) => { const src = p.src || p, pos = p.pos || "50% 35%";
      return `<div class="ph${i === photoIx % ph.length ? " on" : ""}" style="background-image:url('${src}');background-position:${pos}"></div>`; }).join("") + `</div>` +
      `<div class="in"><img class="crest" src="crest.png" alt="Vishnoi family crest" title="${esc(CREST)}"><div><h1>The Vishnoi Family</h1>
       <div class="motto"><span lang="sa">प्रज्ञा · श्रम · स्नेह</span> — think wisely, work hard, care for one another</div><p>Irvine, California · ${fmtDate(todayISO(), { weekday: "long", month: "long", year: "numeric" })}</p></div></div>` +
      (ph.length > 1 ? `<div class="dots" style="right:14px">${ph.map((_, i) => `<button data-photo="${i}" aria-label="Photo ${i + 1}" aria-pressed="${i === photoIx % ph.length}"></button>`).join("")}</div>` : "");
    clearInterval(photoTimer);
    if (ph.length > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches) photoTimer = setInterval(() => showPhoto(photoIx + 1), 8000);
  }
  function showPhoto(i) {
    const ph = photos(); if (!ph.length) return; photoIx = (i + ph.length) % ph.length;
    document.querySelectorAll("#hero .ph").forEach((x, j) => x.classList.toggle("on", j === photoIx));
    document.querySelectorAll("#hero .dots button").forEach((x, j) => x.setAttribute("aria-pressed", j === photoIx));
  }
  function resizePhoto(file) {
    return new Promise((ok, bad) => { const img = new Image(); img.onload = () => {
      const k = Math.min(1, 1400 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src); ok(c.toDataURL("image/jpeg", .8)); }; img.onerror = bad; img.src = URL.createObjectURL(file); });
  }

  function render() {
    document.querySelectorAll("[data-view]").forEach(b => b.setAttribute("aria-selected", b.dataset.view === S.view));
    renderWho(); renderNow(); if (!$("#hero").childElementCount) renderHero();
    ({ month: renderMonth, agenda: renderAgenda, ahana: renderAhana })[S.view]();
  }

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
      ${ro ? `<div class="note">${e.src === "seed" ? "From the family file. Sign in with Google to edit it in the shared calendar." : "Read-only calendar."}</div>` : ""}
      ${S.mode === "local" && !ro ? `<div class="note">Saved on this device only. Open the family link to save it for everyone.</div>` : ""}
      <fieldset ${ro ? "disabled" : ""} style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:12px">
      <div class="seg" role="group" aria-label="Who">${Object.entries(PEOPLE).map(([k, p]) => `<button type="button" class="chip" style="${pc(k)}" data-pick-person="${k}" aria-pressed="${e.person === k}">${p.emoji} ${esc(p.name)}</button>`).join("")}</div>
      <div class="seg" role="group" aria-label="Kind">${Object.entries(KINDS).map(([k, l]) => `<button type="button" class="chip" data-pick-kind="${k}" aria-pressed="${e.kind === k}">${l}</button>`).join("")}</div>
      <label>Title<input type="text" name="title" required value="${esc(e.title)}" placeholder="e.g. Amrita · Client offsite, Dallas"></label>
      <label class="check"><input type="checkbox" name="allDay" ${e.allDay ? "checked" : ""}> All day</label>
      <div class="two" data-allday ${e.allDay ? "" : "hidden"}><label>First day<input type="date" name="start" value="${e.allDay ? e.start : isoInTz(sMs, HOME)}"></label><label>Last day<input type="date" name="end" value="${e.allDay ? e.end : isoInTz(eMs, HOME)}"></label></div>
      <div data-timed ${e.allDay ? "hidden" : ""} style="display:flex;flex-direction:column;gap:10px">
        <div class="two"><label>Starts (local time there)<input type="datetime-local" name="startLocal" value="${localInput(sMs, e.startTz || HOME)}"></label><label>Time zone${tzSelect("startTz", e.startTz || HOME)}</label></div>
        <div class="two"><label>Ends (local time there)<input type="datetime-local" name="endLocal" value="${localInput(eMs, e.endTz || HOME)}"></label><label>Time zone${tzSelect("endTz", e.endTz || HOME)}</label></div>
      </div>
      <label>Where<input type="text" name="location" value="${esc(e.location)}"></label>
      <label>Notes<textarea name="notes">${esc(e.notes)}</textarea></label>
      ${S.mode === "google" ? `<label class="check"><input type="checkbox" name="invite" ${e.invite ? "checked" : ""} ${S.workEmail ? "" : "disabled"}> 📤 Send to work calendar ${S.workEmail ? `<span class="muted small">(${esc(S.workEmail)})</span>` : `<span class="muted small">— set the address in ⚙️ Settings</span>`}</label>` : ""}
      </fieldset>
      ${!isNew && e.recurring ? `<div class="note">Repeating event — this edits only this date.</div>` : ""}
      <div class="acts">${!isNew && !ro ? `<button type="button" class="btn danger sm left" data-del>Delete</button>` : ""}
        <button value="cancel" class="btn ghost sm" formnovalidate>${ro ? "Close" : "Cancel"}</button>${ro ? "" : `<button type="button" class="btn sm" data-save>Save</button>`}</div>`;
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
    body.innerHTML = `<h2>${fmtDate(d, { weekday: "long", month: "long", year: "numeric" })}</h2>${evs.map(rowHTML).join("") || `<p class="muted">Nothing on.</p>`}
      <div class="acts"><button value="close" class="btn ghost sm">Close</button><button type="button" class="btn sm" data-add="${d}">＋ Add on this day</button></div>`;
    dlg.showModal();
  }

  function openSettings() {
    const extra = pref.get("extraCals", {});
    const others = S.cals.filter(c => !C.calendars[c.summary]);
    body.innerHTML = `<h2>Settings</h2>
      <label>Work calendar address <span class="muted small">— events you tick “📤 Send to work calendar” are sent here as invites. Stored on this device only.</span>
        <input type="email" name="work" value="${esc(S.workEmail)}" placeholder="you@company.com"></label>
      ${S.mode === "google" ? `<div><b class="small">Show more of your Google calendars</b><p class="muted small">e.g. Amrita's own calendar, once she shares it with you.</p>
        ${others.map(c => `<label class="check" style="justify-content:space-between"><span>${esc(c.summaryOverride || c.summary)}</span>
        <select data-cal="${esc(c.id)}"><option value="">Hidden</option>${Object.entries(PEOPLE).map(([k, p]) => `<option value="${k}" ${extra[c.id] === k ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>`).join("") || '<p class="muted small">None.</p>'}</div>` : ""}
      <div class="note"><b>The crest.</b> ${esc(CREST.replace(/^The Vishnoi crest — /, ""))}</div>
      <div><b class="small">Family editing</b><p class="muted small">${token() ? "On — everyone with the PIN can add and change events." : "Off — paste the family editing key once (a GitHub token for this repo only) and everyone with the PIN can edit."}</p>
        <label>Family editing key<input type="password" name="ghtoken" value="${esc(token())}" autocomplete="off" placeholder="github_pat_…"></label>
        <div class="seg" style="margin-top:6px"><button type="button" class="btn ghost sm" data-forget>🔒 Lock this device</button></div></div>
      <div><b class="small">Family photos</b><p class="muted small">Shown in the banner. Kept on this device only — never uploaded or committed.</p>
        <div class="thumbs">${pref.get("photos", []).map((p, i) => `<figure><img src="${p.src || p}" alt=""><button type="button" data-rmphoto="${i}" aria-label="Remove photo">✕</button></figure>`).join("")}</div>
        <label class="btn ghost sm" style="flex-direction:row;margin-top:6px;align-self:flex-start">＋ Add photos<input type="file" accept="image/*" multiple hidden data-addphotos></label></div>
      <div><b class="small">Files</b><div class="seg" style="margin-top:6px"><button type="button" class="btn ghost sm" data-export>⬇️ Export .ics (people shown)</button>
        <button type="button" class="btn ghost sm" data-import>⬆️ Import .ics</button></div>
        <p class="muted small">Import is how to bring in an exported calendar (e.g. Amrita's). Signed in, it goes to the shared “Vishnoi Family” calendar; otherwise to this device.</p></div>
      <div class="acts"><button value="close" class="btn ghost sm">Close</button><button type="button" class="btn sm" data-save-settings>Save</button></div>`;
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
    body.querySelector("[data-addphotos]").onchange = async ev => {
      const list = pref.get("photos", []);
      for (const f of ev.target.files) { try { list.push(await resizePhoto(f)); } catch {} }
      try { localStorage.setItem("vfc.photos", JSON.stringify(list)); } catch { alert("Not enough room on this device for that many photos — try fewer."); }
      renderHero(); dlg.close(); openSettings();
    };
    body.querySelectorAll("[data-rmphoto]").forEach(b => b.onclick = () => { const l = pref.get("photos", []); l.splice(+b.dataset.rmphoto, 1); pref.set("photos", l); renderHero(); dlg.close(); openSettings(); });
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
  document.addEventListener("click", ev => {
    const t = ev.target.closest("button"); if (!t) return;
    const key = t.dataset.key, ds = t.dataset;
    if (key) { if (dlg.open) dlg.close(); openEvent(S.events.find(e => e.key === key)); }
    else if (ds.add) { if (dlg.open) dlg.close(); openEvent(null, ds.add); }
    else if (ds.dayopen) openDay(ds.dayopen);
    else if (ds.nav) { S.cursor = ds.nav === "0" ? firstOfMonth(todayISO()) : addMonths(S.cursor, +ds.nav); render(); }
    else if (ds.view) { S.view = ds.view; pref.set("view", S.view); render(); }
    else if (ds.person && !t.closest("dialog")) { S.shown.has(ds.person) ? S.shown.delete(ds.person) : S.shown.add(ds.person); if (!S.shown.size) S.shown.add(ds.person); pref.set("shown", [...S.shown]); render(); }
    else if (ds.themePick) setTheme(ds.themePick);
    else if (ds.photo) showPhoto(+ds.photo);
  });
  document.addEventListener("dblclick", ev => { const d = ev.target.closest(".day"); if (d && !ev.target.closest("button")) openEvent(null, d.dataset.day); });
  document.addEventListener("keydown", ev => {
    if (dlg.open || /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName) || ev.metaKey || ev.ctrlKey) return;
    if (ev.key === "ArrowLeft" && S.view === "month") { S.cursor = addMonths(S.cursor, -1); render(); }
    else if (ev.key === "ArrowRight" && S.view === "month") { S.cursor = addMonths(S.cursor, 1); render(); }
    else if (ev.key === "t") { S.cursor = firstOfMonth(todayISO()); render(); }
    else if (ev.key === "n") { ev.preventDefault(); openEvent(null); }
    else if (["1", "2", "3"].includes(ev.key)) { S.view = ["month", "agenda", "ahana"][+ev.key - 1]; pref.set("view", S.view); render(); }
  });
  $("#addBtn").onclick = () => openEvent(null);
  $("#settingsBtn").onclick = openSettings;
  $("#signin").onclick = () => S.token ? loadGoogle() : tokenClient?.requestAccessToken({ prompt: "consent" });

  function setTheme(t) { document.documentElement.dataset.theme = t; pref.set("theme", t); document.querySelectorAll("[data-theme-pick]").forEach(b => b.setAttribute("aria-pressed", b.dataset.themePick === t)); }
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
    window.FAMILY_SEED = seed; loadLocal(); $("#hero").innerHTML = ""; render();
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
  status(C.googleClientId ? "" : window.FAMILY_SEED ? "Preview · local data" : "");
  render();
  initGoogle();
  unlockFlow();
  const refresh = () => { if (S.mode === "shared" && !dlg.open && !document.hidden) loadShared().catch(() => {}); };
  setInterval(refresh, 90000); document.addEventListener("visibilitychange", refresh);
  window.__vfc = { S, zoned, span, parseICS, decryptSeed }; // for tests
})();
