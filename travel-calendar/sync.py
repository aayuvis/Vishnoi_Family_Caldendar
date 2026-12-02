#!/usr/bin/env python3
"""Sync trips.json (and family.json) into dedicated, shared Google Calendars.

    python sync.py --dry-run                     # show what would change, write nothing
    python sync.py                               # create / update events
    python sync.py --prune                       # ...and delete events removed from the file (asks first)
    python sync.py --share amshadangi@gmail.com --role writer
    python sync.py --file family.json            # the family calendar (Amrita + Ahana)
    python sync.py --invite you@work.com         # also send each trip as an invite to a work calendar

Each event carries extendedProperties.private.tripId = <id>, so re-running never duplicates.
Only the calendar named in the file (default "Aayush Travel") is ever touched — never primary.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

SCOPES = ["https://www.googleapis.com/auth/calendar"]
HERE = Path(__file__).resolve().parent
DEFAULT_CALENDAR = "Aayush Travel"
HOME_TZ = "America/Los_Angeles"
COLOR_FLIGHT, COLOR_TRIP = "9", "5"
PERSON_COLORS = {"ahana": "5", "amrita": "3", "family": "10", "aayush": "9"}


# ── loading & validation ─────────────────────────────────────────────────────

def load(path: Path) -> tuple[str, list[dict]]:
    """A file is either a bare list of events (trips.json) or {"calendar": ..., "events": [...]}."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        return DEFAULT_CALENDAR, data
    return data.get("calendar", DEFAULT_CALENDAR), data.get("events", [])


def validate(events: list[dict]) -> list[str]:
    """Problems are reported, never silently fixed (the dates are the user's, not ours)."""
    problems, seen = [], set()
    for e in events:
        i = e.get("id")
        if not i:
            problems.append(f"event without id: {e.get('title')!r}")
            continue
        if i in seen:
            problems.append(f"duplicate id: {i}")
        seen.add(i)
        try:
            if e.get("allDay", True):
                s, t = dt.date.fromisoformat(e["start"]), dt.date.fromisoformat(e["end"])
                if t < s:
                    problems.append(f"{i}: ends before it starts")
            else:
                s, t = instant(e["start"], e["startTz"]), instant(e["end"], e["endTz"])
                if t <= s:
                    problems.append(f"{i}: ends before it starts ({s:%Y-%m-%dT%H:%MZ} → {t:%Y-%m-%dT%H:%MZ})")
        except (KeyError, ValueError) as err:
            problems.append(f"{i}: bad date/time/zone ({err})")
    return problems


def instant(local: str, tz: str) -> dt.datetime:
    return dt.datetime.fromisoformat(local).replace(tzinfo=ZoneInfo(tz)).astimezone(dt.timezone.utc)


# ── the event body ───────────────────────────────────────────────────────────

def body(e: dict, invite: list[str] | None = None) -> dict:
    flight = not e.get("allDay", True)
    b = {
        "summary": e["title"],
        "location": e.get("location", ""),
        "description": e.get("notes", ""),
        "transparency": "opaque",
        "extendedProperties": {"private": {"tripId": e["id"], "source": "file"}},
    }
    if e.get("person"):
        b["extendedProperties"]["private"]["person"] = e["person"]
    if e.get("kind"):
        b["extendedProperties"]["private"]["kind"] = e["kind"]
    if flight:
        b["start"] = {"dateTime": e["start"], "timeZone": e["startTz"]}
        b["end"] = {"dateTime": e["end"], "timeZone": e["endTz"]}
        mins = e.get("reminders", [1440, 180])
        b["reminders"] = {"useDefault": False, "overrides": [{"method": "popup", "minutes": m} for m in mins]}
        b["colorId"] = COLOR_FLIGHT
    else:
        last = dt.date.fromisoformat(e["end"])
        b["start"] = {"date": e["start"]}
        b["end"] = {"date": (last + dt.timedelta(days=1)).isoformat()}  # Google's end date is exclusive
        b["reminders"] = {"useDefault": True}
        b["colorId"] = PERSON_COLORS.get(e.get("person", ""), COLOR_TRIP)
    if e.get("recurrence"):
        b["recurrence"] = e["recurrence"]
    if invite and e.get("invite"):  # only the activities marked "invite": true
        b["attendees"] = [{"email": x} for x in invite]
        b["guestsCanModify"] = False
    return b


def with_existing_guests(want: dict, have: dict | None, invite: list[str] | None = None) -> dict:
    """patch() replaces the guest list — keep anyone already invited (e.g. by Amrita in Google).
    An activity no longer marked for invite loses only the work address (Google sends a cancellation)."""
    if not have:
        return want
    if "attendees" not in want:
        drop = {x.lower() for x in invite or []}
        guests = have.get("attendees", [])
        if drop and any(a.get("email", "").lower() in drop for a in guests):
            return {**want, "attendees": [a for a in guests if a.get("email", "").lower() not in drop]}
        return want
    mine = {a["email"].lower() for a in want["attendees"]}
    kept = [a for a in have.get("attendees", []) if a.get("email", "").lower() not in mine]
    return {**want, "attendees": kept + want["attendees"]}


def differs(want: dict, have: dict) -> bool:
    """True if any field we own differs from what's in Google."""
    for k, v in want.items():
        h = have.get(k)
        if k in ("start", "end"):
            if "date" in v:
                if h.get("date") != v["date"]:
                    return True
            else:
                if h.get("timeZone") != v["timeZone"] or not same_instant(h.get("dateTime"), v["dateTime"], v["timeZone"]):
                    return True
        elif k == "extendedProperties":
            hp = (h or {}).get("private", {})
            if any(hp.get(a) != b for a, b in v["private"].items()):
                return True
        elif k == "attendees":
            if {a.get("email", "").lower() for a in (h or [])} != {a["email"].lower() for a in v}:
                return True
        elif k == "guestsCanModify":
            if bool(h) != bool(v):
                return True
        elif k == "reminders":
            hv = h or {"useDefault": True}
            if hv.get("useDefault") != v["useDefault"]:
                return True
            if not v["useDefault"] and sorted(o["minutes"] for o in hv.get("overrides", [])) != sorted(o["minutes"] for o in v["overrides"]):
                return True
        elif (h or "") != (v or ""):
            return True
    return False


def same_instant(have: str | None, local: str, tz: str) -> bool:
    if not have:
        return False
    return dt.datetime.fromisoformat(have.replace("Z", "+00:00")) == dt.datetime.fromisoformat(local).replace(tzinfo=ZoneInfo(tz))


def settings() -> dict:
    """Optional, gitignored: {"invite": {"trips.json": ["you@work.com"]}}"""
    f = HERE / "settings.json"
    return json.loads(f.read_text()) if f.exists() else {}


# ── Google ───────────────────────────────────────────────────────────────────

def service():
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow
    from googleapiclient.discovery import build

    creds_file, token_file = HERE / "credentials.json", HERE / "token.json"
    creds = Credentials.from_authorized_user_file(str(token_file), SCOPES) if token_file.exists() else None
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            if not creds_file.exists():
                sys.exit("credentials.json not found — see README.md › One-time setup.")
            creds = InstalledAppFlow.from_client_secrets_file(str(creds_file), SCOPES).run_local_server(port=0)
        token_file.write_text(creds.to_json())
        os.chmod(token_file, 0o600)
    return build("calendar", "v3", credentials=creds, cache_discovery=False)


def find_calendar(svc, name: str) -> str | None:
    page = None
    while True:
        r = svc.calendarList().list(pageToken=page, minAccessRole="writer").execute()
        for c in r.get("items", []):
            if c.get("summary") == name and not c.get("primary"):
                return c["id"]
        page = r.get("nextPageToken")
        if not page:
            return None


def ensure_calendar(svc, name: str, dry: bool) -> str | None:
    cid = find_calendar(svc, name)
    if cid:
        return cid
    print(f"+ calendar  {name}  ({HOME_TZ})")
    if dry:
        return None
    return svc.calendars().insert(body={"summary": name, "timeZone": HOME_TZ}).execute()["id"]


def find_event(svc, cid: str, trip_id: str) -> dict | None:
    r = svc.events().list(calendarId=cid, privateExtendedProperty=f"tripId={trip_id}",
                          showDeleted=False, maxResults=5).execute()
    items = r.get("items", [])
    if len(items) > 1:
        print(f"  ! {trip_id}: {len(items)} copies in Google — updating the first; delete the others by hand")
    return items[0] if items else None


def sync_events(svc, cid: str | None, events: list[dict], dry: bool, invite: list[str] | None = None) -> dict:
    """invite: guest e-mails (e.g. the work calendar). Google e-mails them only when something changes."""
    tally = {"created": 0, "updated": 0, "unchanged": 0}
    send = "all" if invite else "none"
    for e in events:
        want = with_existing_guests(body(e, invite), None)
        have = find_event(svc, cid, e["id"]) if cid else None
        if have is not None:
            want = with_existing_guests(want, have, invite)
        if have is None:
            tally["created"] += 1
            print(f"+ create    {e['id']:<24} {e['title']}")
            if not dry:
                svc.events().insert(calendarId=cid, body=want, sendUpdates=send).execute()
        elif differs(want, have):
            tally["updated"] += 1
            print(f"~ update    {e['id']:<24} {e['title']}")
            if not dry:
                svc.events().patch(calendarId=cid, eventId=have["id"], body=want,
                                   sendUpdates=send).execute()
        else:
            tally["unchanged"] += 1
            print(f"= unchanged {e['id']:<24} {e['title']}")
    return tally


def prune(svc, cid: str, keep: set[str], dry: bool, yes: bool) -> int:
    doomed, page = [], None
    while True:
        r = svc.events().list(calendarId=cid, pageToken=page, showDeleted=False, maxResults=250).execute()
        for ev in r.get("items", []):
            tid = ev.get("extendedProperties", {}).get("private", {}).get("tripId")
            # only events this script made from the file; app- or hand-made events are never pruned
            if tid and tid not in keep and ev["extendedProperties"]["private"].get("source") == "file":
                doomed.append(ev)
        page = r.get("nextPageToken")
        if not page:
            break
    for ev in doomed:
        print(f"- delete    {ev['extendedProperties']['private']['tripId']:<24} {ev.get('summary')}")
    if not doomed or dry:
        return len(doomed)
    if not yes and input(f"Delete these {len(doomed)} event(s)? [y/N] ").strip().lower() != "y":
        print("  kept them.")
        return 0
    for ev in doomed:
        svc.events().delete(calendarId=cid, eventId=ev["id"]).execute()
    return len(doomed)


def share(svc, cid: str, email: str, role: str, dry: bool) -> None:
    rules = svc.acl().list(calendarId=cid).execute().get("items", [])
    for r in rules:
        if r.get("scope", {}).get("type") == "user" and r["scope"].get("value", "").lower() == email.lower():
            if r.get("role") == role:
                print(f"= shared    {email} already has {role}")
            else:
                print(f"! shared    {email} has {r.get('role')}, not {role} — left as is (change it in Google Calendar settings)")
            return
    print(f"+ share     {email} as {role}  (Google emails an invite; it must be accepted)")
    if not dry:
        svc.acl().insert(calendarId=cid, body={"role": role, "scope": {"type": "user", "value": email}},
                         sendNotifications=True).execute()


# ── CLI ──────────────────────────────────────────────────────────────────────

def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--file", default=str(HERE / "trips.json"))
    p.add_argument("--dry-run", action="store_true", help="print what would change; write nothing")
    p.add_argument("--prune", action="store_true", help="delete events whose id is no longer in the file")
    p.add_argument("--yes", action="store_true", help="don't ask before pruning")
    p.add_argument("--share", metavar="EMAIL")
    p.add_argument("--role", choices=["writer", "reader"], default="writer")
    p.add_argument("--invite", metavar="EMAIL", action="append",
                   help="add EMAIL as a guest on every event in the file and send the invite "
                        "(e.g. your Bromic work calendar). Repeatable. Also read from settings.json → invite")
    a = p.parse_args(argv)

    name, events = load(Path(a.file))
    invite = a.invite or settings().get("invite", {}).get(Path(a.file).name) or None
    problems = validate(events)
    if problems:
        print("Not syncing — fix these in the file first:\n  " + "\n  ".join(problems))
        return 2

    if a.dry_run and not (HERE / "token.json").exists() and not (HERE / "credentials.json").exists():
        print(f"(offline dry run — no Google credentials yet; showing the bodies that would go to '{name}')")
        for e in events:
            print(json.dumps(body(e, invite), ensure_ascii=False))
        return 0

    svc = service()
    cid = ensure_calendar(svc, name, a.dry_run)
    tally = sync_events(svc, cid, events, a.dry_run, invite)
    if invite:
        print(f"  invites → {', '.join(invite)} (sent only for created/updated events)")
    if a.prune and cid:
        tally["deleted"] = prune(svc, cid, {e["id"] for e in events}, a.dry_run, a.yes)
    if a.share:
        if cid:
            share(svc, cid, a.share, a.role, a.dry_run)
        else:
            print(f"+ share     {a.share} as {a.role} (after the calendar is created)")
    print(("DRY RUN — nothing written. " if a.dry_run else "") + "  ".join(f"{k}: {v}" for k, v in tally.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
