/* Holidays — public knowledge, so plain (not encrypted). Shown as icons on the calendar, not as events.
   US holidays are computed by rule for any year. Hindu festivals follow the lunar calendar, so they are a
   table: New Delhi panchang dates cross-checked across several almanacs (Dec 2026). Where US observance
   can fall a day earlier, or sources disagree, `note` says so — confirm with the local temple. */
(() => {
  const HINDU = [
    // 2027
    ["2027-01-14", "Makar Sankranti", "🪁", "Sun enters Makara on the evening of 14 Jan US time (15 Jan in India)."],
    ["2027-02-11", "Vasant Panchami", "🌼"],
    ["2027-03-06", "Maha Shivaratri", "🔱"],
    ["2027-03-21", "Holika Dahan", "🔥"],
    ["2027-03-22", "Holi", "🎨"],
    ["2027-04-15", "Ram Navami", "🏹"],
    ["2027-07-05", "Jagannath Rath Yatra", "🛕", "Puri, Odisha."],
    ["2027-08-17", "Raksha Bandhan", "🧵"],
    ["2027-08-25", "Janmashtami", "🦚", "Some almanacs give 24 Aug."],
    ["2027-09-04", "Ganesh Chaturthi", "🐘"],
    ["2027-09-30", "Navratri begins", "🌺", "Sharad Navratri, nine nights."],
    ["2027-10-09", "Dussehra", "🏹", "Some almanacs give 10 Oct."],
    ["2027-10-18", "Karwa Chauth", "🌕", "Fast from sunrise to moonrise. US date (India: 19 Oct)."],
    ["2027-10-27", "Dhanteras", "🪙"],
    ["2027-10-29", "Diwali", "🪔", "Lakshmi Puja. Some US almanacs give 28 Oct — check the temple."],
    ["2027-10-30", "Govardhan Puja", "⛰️"],
    ["2027-10-31", "Bhai Dooj", "🧡"],
    // 2028 (first almanac listings; confirm nearer the time)
    ["2028-02-22", "Maha Shivaratri", "🔱"],
    ["2028-03-10", "Holika Dahan", "🔥"],
    ["2028-03-11", "Holi", "🎨"],
    ["2028-06-24", "Jagannath Rath Yatra", "🛕", "Puri, Odisha."],
    ["2028-08-05", "Raksha Bandhan", "🧵"],
    ["2028-08-13", "Janmashtami", "🦚"],
    ["2028-08-23", "Ganesh Chaturthi", "🐘"],
    ["2028-09-27", "Dussehra", "🏹"],
    ["2028-10-07", "Karwa Chauth", "🌕", "Fast from sunrise to moonrise. Confirm the US date nearer the time."],
    ["2028-10-15", "Dhanteras", "🪙"],
    ["2028-10-17", "Diwali", "🪔", "Lakshmi Puja."],
  ];

  const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  /** nth weekday (0=Sun) of a month; n = -1 for the last */
  function nth(y, m, wd, n) {
    if (n > 0) { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return iso(y, m, 1 + ((wd - first + 7) % 7) + (n - 1) * 7); }
    const lastD = new Date(Date.UTC(y, m, 0)).getUTCDate(), lastW = new Date(Date.UTC(y, m - 1, lastD)).getUTCDay();
    return iso(y, m, lastD - ((lastW - wd + 7) % 7));
  }
  function easter(y) { // anonymous Gregorian algorithm
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
      h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
      mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
    return iso(y, mo, da);
  }
  function us(y) {
    const F = "Federal holiday";
    return [
      [iso(y, 1, 1), "New Year's Day", "🎆", F],
      [nth(y, 1, 1, 3), "Martin Luther King Jr. Day", "🕊️", F],
      [iso(y, 2, 14), "Valentine's Day", "💝"],
      [nth(y, 2, 1, 3), "Presidents' Day", "🏛️", F],
      [easter(y), "Easter", "🐣"],
      [nth(y, 5, 0, 2), "Mother's Day", "💐"],
      [nth(y, 5, 1, -1), "Memorial Day", "🎖️", F],
      [nth(y, 6, 0, 3), "Father's Day", "👔"],
      [iso(y, 6, 19), "Juneteenth", "✊🏾", F],
      [iso(y, 7, 4), "Independence Day", "🇺🇸", F],
      [nth(y, 9, 1, 1), "Labor Day", "🛠️", F],
      [nth(y, 10, 1, 2), "Indigenous Peoples' / Columbus Day", "🧭", F],
      [iso(y, 10, 31), "Halloween", "🎃"],
      [iso(y, 11, 11), "Veterans Day", "🎗️", F],
      [nth(y, 11, 4, 4), "Thanksgiving", "🦃", F],
      [iso(y, 12, 24), "Christmas Eve", "✨"],
      [iso(y, 12, 25), "Christmas", "🎄", F],
      [iso(y, 12, 31), "New Year's Eve", "🥂"],
    ];
  }

  // short labels for the month grid (full names stay in lists and tooltips)
  const SHORT = { "Martin Luther King Jr. Day": "MLK Day", "Indigenous Peoples' / Columbus Day": "Columbus Day", "Independence Day": "July 4th",
    "Jagannath Rath Yatra": "Rath Yatra", "Navratri begins": "Navratri", "Govardhan Puja": "Govardhan", "Makar Sankranti": "Sankranti",
    "Vasant Panchami": "Vasant Panchami", "Maha Shivaratri": "Shivaratri", "Raksha Bandhan": "Rakhi", "Ganesh Chaturthi": "Ganesh Chaturthi",
    "New Year's Day": "New Year", "New Year's Eve": "New Year's Eve", "Valentine's Day": "Valentine's", "Christmas Eve": "Christmas Eve" };
  const cache = {};
  /** all holidays for a year: [{date, name, icon, kind: "hindu"|"us", note}] */
  window.HOLIDAYS = {
    year(y) {
      return cache[y] ??= [
        ...us(y).map(([date, name, icon, note]) => ({ date, name, short: SHORT[name] || name, icon, kind: "us", note: note || "" })),
        ...HINDU.filter(h => h[0].startsWith(y + "-")).map(([date, name, icon, note]) => ({ date, name, short: SHORT[name] || name, icon, kind: "hindu", note: note || "" })),
      ].sort((a, b) => a.date.localeCompare(b.date));
    },
    between(a, b) { const out = []; for (let y = +a.slice(0, 4); y <= +b.slice(0, 4); y++) out.push(...this.year(y).filter(h => h.date >= a && h.date <= b)); return out; },
    _test: { nth, easter },
  };
})();
