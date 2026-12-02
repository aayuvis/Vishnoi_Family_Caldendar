"""Offline tests: times, all-day ranges, idempotency, prune and share — against a fake Google.

    python -m unittest test_sync -v
"""
import copy
import datetime as dt
import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from zoneinfo import ZoneInfo

import make_ics
import sync

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE / "trips.json"
private = unittest.skipUnless(EXAMPLE.exists(), "needs the private trips.json (kept out of this public repo)")


class Exec:
    def __init__(self, fn): self.fn = fn
    def execute(self): return self.fn()


class FakeGoogle:
    """Just enough of the Calendar v3 client: calendarList, calendars, events, acl."""
    def __init__(self):
        self.cals = [{"id": "primary-id", "summary": "me@example.com", "primary": True}]
        self.events, self.acl_rules, self.n, self.writes = {}, {}, 0, []

    def calendarList(self): return self
    def calendars(self): return self
    def acl(self): return self.ACL(self)

    def list(self, pageToken=None, minAccessRole=None):  # calendarList.list
        return Exec(lambda: {"items": copy.deepcopy(self.cals)})

    def insert(self, body):  # calendars.insert
        def go():
            self.cals.append({"id": "travel-id", **body}); self.events["travel-id"] = {}
            self.writes.append(("calendar", body["summary"])); return {"id": "travel-id"}
        return Exec(go)

    class Events:
        def __init__(s, g): s.g = g
        def list(s, calendarId, privateExtendedProperty=None, pageToken=None, **_):
            assert calendarId != "primary-id", "touched primary"
            items = list(s.g.events.get(calendarId, {}).values())
            if privateExtendedProperty:
                k, v = privateExtendedProperty.split("=", 1)
                items = [e for e in items if e.get("extendedProperties", {}).get("private", {}).get(k) == v]
            return Exec(lambda: {"items": copy.deepcopy(items)})
        def insert(s, calendarId, body, sendUpdates=None):
            assert calendarId != "primary-id"
            def go():
                s.g.n += 1; eid = f"e{s.g.n}"; ev = google_echo({**copy.deepcopy(body), "id": eid})
                s.g.events[calendarId][eid] = ev; s.g.writes.append(("insert", eid, sendUpdates)); return ev
            return Exec(go)
        def patch(s, calendarId, eventId, body, sendUpdates=None):
            def go():
                s.g.events[calendarId][eventId].update(google_echo(copy.deepcopy(body)))
                s.g.writes.append(("patch", eventId, sendUpdates)); return s.g.events[calendarId][eventId]
            return Exec(go)
        def delete(s, calendarId, eventId):
            def go(): s.g.events[calendarId].pop(eventId); s.g.writes.append(("delete", eventId))
            return Exec(go)

    class ACL:
        def __init__(s, g): s.g = g
        def list(s, calendarId): return Exec(lambda: {"items": list(s.g.acl_rules.values())})
        def insert(s, calendarId, body, sendNotifications=True):
            def go(): s.g.acl_rules[body["scope"]["value"]] = body; s.g.writes.append(("acl", body["scope"]["value"]))
            return Exec(go)


def google_echo(b):
    """Google returns dateTime with an offset, not the naive local string we sent."""
    for k in ("start", "end"):
        if k in b and "dateTime" in b[k]:
            local = dt.datetime.fromisoformat(b[k]["dateTime"]).replace(tzinfo=ZoneInfo(b[k]["timeZone"]))
            b[k] = {"dateTime": local.isoformat(), "timeZone": b[k]["timeZone"]}
    return b


def make():
    """g.events is both the store (a dict of calendars) and, when called, the events API."""
    g = FakeGoogle()
    api = FakeGoogle.Events(g)
    class Store(dict):
        def __call__(self): return api
    g.events = Store()
    return g


def quiet(fn, *a, **k):
    with redirect_stdout(io.StringIO()) as out:
        r = fn(*a, **k)
    return r, out.getvalue()


@private
class Times(unittest.TestCase):
    def setUp(self):
        self.name, self.trips = sync.load(EXAMPLE)
        self.by = {t["id"]: t for t in self.trips}

    def test_valid(self):
        self.assertEqual(sync.validate(self.trips), [])

    def test_flight_utc_matches_handover(self):
        ua839, ua842 = self.by["ua839-2027-02-11"], self.by["ua842-2027-02-20"]
        f = "%Y-%m-%dT%H:%MZ"
        self.assertEqual(sync.instant(ua839["start"], ua839["startTz"]).strftime(f), "2027-02-12T06:35Z")
        self.assertEqual(sync.instant(ua839["end"], ua839["endTz"]).strftime(f), "2027-02-12T22:05Z")
        self.assertEqual(sync.instant(ua842["start"], ua842["startTz"]).strftime(f), "2027-02-20T00:20Z")
        self.assertEqual(sync.instant(ua842["end"], ua842["endTz"]).strftime(f), "2027-02-20T14:00Z")
        dur = lambda t: sync.instant(t["end"], t["endTz"]) - sync.instant(t["start"], t["startTz"])
        self.assertEqual(dur(ua839), dt.timedelta(hours=15, minutes=30))
        self.assertEqual(dur(ua842), dt.timedelta(hours=13, minutes=40))

    def test_all_day_end_is_exclusive(self):
        ends = {i: sync.body(self.by[i])["end"]["date"] for i in ("au-dec-2026", "vegas-feb-2027", "sydney-feb-2027")}
        self.assertEqual(ends, {"au-dec-2026": "2026-12-29", "vegas-feb-2027": "2027-02-04", "sydney-feb-2027": "2027-02-21"})

    def test_flight_body(self):
        b = sync.body(self.by["ua839-2027-02-11"])
        self.assertEqual(b["start"], {"dateTime": "2027-02-11T22:35:00", "timeZone": "America/Los_Angeles"})
        self.assertEqual(b["end"], {"dateTime": "2027-02-13T09:05:00", "timeZone": "Australia/Sydney"})
        self.assertEqual(b["reminders"]["overrides"], [{"method": "popup", "minutes": 1440}, {"method": "popup", "minutes": 180}])
        self.assertFalse(b["reminders"]["useDefault"])
        self.assertEqual((b["transparency"], b["colorId"]), ("opaque", "9"))
        self.assertEqual(b["extendedProperties"]["private"]["tripId"], "ua839-2027-02-11")

    def test_bad_dates_are_flagged_not_fixed(self):
        bad = dict(self.by["ua842-2027-02-20"], endTz="Australia/Sydney")  # would land before take-off
        self.assertTrue(sync.validate([bad]))
        self.assertTrue(sync.validate([self.by["vegas-feb-2027"], self.by["vegas-feb-2027"]]))  # duplicate id


@private
class Sync(unittest.TestCase):
    def setUp(self):
        self.name, self.trips = sync.load(EXAMPLE)
        self.g = make()

    def run_sync(self, trips=None, dry=False, invite=None):
        cid, _ = quiet(sync.ensure_calendar, self.g, self.name, dry)
        tally, out = quiet(sync.sync_events, self.g, cid, trips or self.trips, dry, invite)
        return cid, tally, out

    def test_first_run_creates_calendar_and_five(self):
        cid, tally, _ = self.run_sync()
        cal = next(c for c in self.g.cals if c["id"] == cid)
        self.assertEqual((cal["summary"], cal["timeZone"]), ("Aayush Travel", "America/Los_Angeles"))
        self.assertEqual(tally, {"created": 5, "updated": 0, "unchanged": 0})
        self.assertEqual(len(self.g.events["travel-id"]), 5)

    def test_second_run_is_a_no_op(self):
        self.run_sync()
        before = len(self.g.writes)
        _, tally, _ = self.run_sync()
        self.assertEqual(tally, {"created": 0, "updated": 0, "unchanged": 5})
        self.assertEqual(len(self.g.writes), before)
        self.assertEqual(len(self.g.events["travel-id"]), 5)

    def test_edit_patches_not_duplicates(self):
        self.run_sync()
        changed = [dict(t, notes=t["notes"] + " (seat 21A)") if t["id"] == "ua839-2027-02-11" else t for t in self.trips]
        _, tally, _ = self.run_sync(changed)
        self.assertEqual(tally, {"created": 0, "updated": 1, "unchanged": 4})
        self.assertEqual(len(self.g.events["travel-id"]), 5)

    def test_dry_run_writes_nothing(self):
        _, tally, _ = self.run_sync(dry=True)
        self.assertEqual(self.g.writes, [])
        self.assertEqual(tally["created"], 5)

    def test_prune_only_removed_and_only_when_confirmed(self):
        cid, _, _ = self.run_sync()
        keep = {t["id"] for t in self.trips} - {"vegas-feb-2027"}
        n, _ = quiet(sync.prune, self.g, cid, keep, dry=True, yes=True)
        self.assertEqual((n, len(self.g.events[cid])), (1, 5))
        n, _ = quiet(sync.prune, self.g, cid, keep, dry=False, yes=True)
        self.assertEqual((n, len(self.g.events[cid])), (1, 4))

    def test_prune_spares_events_added_in_the_app(self):
        cid, _, _ = self.run_sync()
        self.g.events[cid]["amrita1"] = {"id": "amrita1", "summary": "Amrita · Offsite",
                                         "extendedProperties": {"private": {"tripId": "app-x1", "person": "amrita"}}}
        n, _ = quiet(sync.prune, self.g, cid, {t["id"] for t in self.trips}, dry=False, yes=True)
        self.assertEqual(n, 0)
        self.assertIn("amrita1", self.g.events[cid])

    def test_share_once(self):
        cid, _, _ = self.run_sync()
        quiet(sync.share, self.g, cid, "amrita@example.com", "writer", False)
        _, out = quiet(sync.share, self.g, cid, "Amrita@Example.com", "writer", False)
        self.assertEqual([w for w in self.g.writes if w[0] == "acl"], [("acl", "amrita@example.com")])
        self.assertIn("already has writer", out)

    def test_work_invite_sent_once_and_keeps_other_guests(self):
        work = ["aayush@work.example"]
        self.run_sync()  # first without invites: nothing e-mailed
        self.assertTrue(all(w[2] == "none" for w in self.g.writes if w[0] in ("insert", "patch")))
        ev = next(iter(self.g.events["travel-id"].values()))
        ev["attendees"] = [{"email": "amrita@example.com"}]  # someone added a guest in Google
        flagged = [dict(t, invite=True) for t in self.trips]
        _, tally, _ = self.run_sync(flagged, invite=work)
        self.assertEqual(tally["updated"], 5)
        self.assertEqual({a["email"] for a in ev["attendees"]}, {"amrita@example.com", "aayush@work.example"})
        self.assertTrue(all(w[2] == "all" for w in self.g.writes if w[0] == "patch"))
        n = len(self.g.writes)
        _, tally, _ = self.run_sync(flagged, invite=work)  # re-run: no repeat invites
        self.assertEqual((tally["unchanged"], len(self.g.writes)), (5, n))

    def test_invite_only_selected_and_unselecting_cancels(self):
        work = ["aayush@work.example"]
        pick = lambda ids: [dict(t, invite=t["id"] in ids) for t in self.trips]
        self.run_sync(pick({"ua839-2027-02-11", "ua842-2027-02-20"}), invite=work)
        guests = {e["extendedProperties"]["private"]["tripId"]: {a["email"] for a in e.get("attendees", [])}
                  for e in self.g.events["travel-id"].values()}
        self.assertEqual({k for k, v in guests.items() if v}, {"ua839-2027-02-11", "ua842-2027-02-20"})
        _, tally, _ = self.run_sync(pick({"ua839-2027-02-11"}), invite=work)  # UA 842 unticked
        self.assertEqual((tally["updated"], tally["unchanged"]), (1, 4))
        ua842 = next(e for e in self.g.events["travel-id"].values() if e["extendedProperties"]["private"]["tripId"] == "ua842-2027-02-20")
        self.assertEqual(ua842["attendees"], [])

    def test_never_touches_primary(self):
        self.g.cals[0]["summary"] = "Aayush Travel"  # even if primary has the same name
        cid, _, _ = self.run_sync()
        self.assertNotEqual(cid, "primary-id")


@private
class Ics(unittest.TestCase):
    def test_ics(self):
        _, trips = sync.load(EXAMPLE)
        text = make_ics.ics(trips)
        self.assertIn("UID:ua839-2027-02-11@aayush-travel", text)
        self.assertIn("DTSTART:20270212T063500Z", text)
        self.assertIn("DTEND:20270212T220500Z", text)
        self.assertIn("DTSTART:20270220T002000Z", text)
        self.assertIn("DTEND:20270220T140000Z", text)
        self.assertIn("DTSTART;VALUE=DATE:20261206", text)
        self.assertIn("DTEND;VALUE=DATE:20261229", text)
        self.assertEqual(text.count("TRIGGER:-PT24H"), 2)
        self.assertEqual(text.count("TRIGGER:-PT3H"), 2)
        self.assertTrue(all(len(l.encode()) <= 75 for l in text.split("\r\n")))


class Examples(unittest.TestCase):
    def test_example_files_valid(self):
        for f in ("trips.example.json", "family.example.json"):
            self.assertEqual(sync.validate(sync.load(HERE / f)[1]), [], f)

    def test_example_bodies(self):
        _, ev = sync.load(HERE / "trips.example.json")
        b = sync.body(ev[1], ["work@example.com"])
        self.assertEqual(b["end"], {"dateTime": "2027-05-10T14:05:00", "timeZone": "America/Chicago"})
        self.assertEqual(b["attendees"], [{"email": "work@example.com"}])
        self.assertEqual(sync.body(ev[0])["end"], {"date": "2027-05-13"})


class Family(unittest.TestCase):
    def test_family_file_valid(self):
        f = HERE / ("family.json" if (HERE / "family.json").exists() else "family.example.json")
        name, events = sync.load(f)
        self.assertEqual(name, "Vishnoi Family")
        self.assertEqual(sync.validate(events), [])


if __name__ == "__main__":
    unittest.main()
