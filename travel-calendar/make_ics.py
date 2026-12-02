#!/usr/bin/env python3
"""Fallback when Google isn't available: trips.json → aayush-travel-2027.ics (iCloud / Outlook import).

    python make_ics.py                       # trips.json → aayush-travel-2027.ics
    python make_ics.py family.json family.ics

All-day events use DTSTART;VALUE=DATE with an exclusive DTEND. Timed events are written in UTC
with two alarms (-PT24H, -PT3H). UID = <id>@aayush-travel, so re-importing updates, not duplicates.
"""
import datetime as dt
import sys
from pathlib import Path

from sync import HERE, instant, load, validate


def esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def fold(line: str) -> str:
    """RFC 5545: lines longer than 75 octets are folded."""
    out, b = [], line.encode()
    while len(b) > 75:
        cut = 75 if not out else 74
        while (b[cut] & 0xC0) == 0x80:  # don't split a UTF-8 character
            cut -= 1
        out.append(b[:cut].decode())
        b = b[cut:]
    out.append(b.decode())
    return "\r\n ".join(out)


def ics(events, calname="Aayush Travel") -> str:
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vishnoi Family//Travel Calendar//EN",
         "CALSCALE:GREGORIAN", f"X-WR-CALNAME:{calname}", "X-WR-TIMEZONE:America/Los_Angeles"]
    for e in events:
        L += ["BEGIN:VEVENT", f"UID:{e['id']}@aayush-travel", f"DTSTAMP:{stamp}", f"SUMMARY:{esc(e['title'])}"]
        if e.get("allDay", True):
            end = dt.date.fromisoformat(e["end"]) + dt.timedelta(days=1)
            L += [f"DTSTART;VALUE=DATE:{e['start'].replace('-', '')}", f"DTEND;VALUE=DATE:{end:%Y%m%d}"]
        else:
            s, t = instant(e["start"], e["startTz"]), instant(e["end"], e["endTz"])
            L += [f"DTSTART:{s:%Y%m%dT%H%M%SZ}", f"DTEND:{t:%Y%m%dT%H%M%SZ}"]
        for r in e.get("recurrence", []):
            L.append(r)
        if e.get("location"):
            L.append(f"LOCATION:{esc(e['location'])}")
        if e.get("notes"):
            L.append(f"DESCRIPTION:{esc(e['notes'])}")
        L.append("TRANSP:OPAQUE")
        if not e.get("allDay", True):
            for trig, label in (("-PT24H", "24 hours"), ("-PT3H", "3 hours")):
                L += ["BEGIN:VALARM", "ACTION:DISPLAY", f"DESCRIPTION:{esc(e['title'])} in {label}",
                      f"TRIGGER:{trig}", "END:VALARM"]
        L.append("END:VEVENT")
    L.append("END:VCALENDAR")
    return "\r\n".join(fold(x) for x in L) + "\r\n"


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "trips.json"
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "aayush-travel-2027.ics"
    name, events = load(src)
    if problems := validate(events):
        sys.exit("Fix first:\n  " + "\n  ".join(problems))
    dst.write_text(ics(events, name), encoding="utf-8", newline="")
    print(f"wrote {dst} ({len(events)} events)")
