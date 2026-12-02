# travel-calendar

Syncs JSON files into dedicated Google calendars. It never writes to anyone's primary calendar.

| File | Calendar | Committed? |
|---|---|---|
| `trips.json` | **Aayush Travel** (a bare list of events) | no, private |
| `family.json` | **Vishnoi Family** (`{"calendar", "events", "wins", "inProgress"}`) | no, private |
| `*.example.json` | the format | yes |
| `credentials.json`, `token.json`, `settings.json` | OAuth client, login, work-invite address | **never** |

## Commands

```bash
python sync.py --dry-run                 # what would change; writes nothing (works offline before setup)
python sync.py                           # create / update — re-running never duplicates
python sync.py --prune                   # also delete events whose id left the file (asks first)
python sync.py --share EMAIL --role writer
python sync.py --file family.json        # the family calendar
python sync.py --invite you@work.com     # send events marked "invite": true to a work calendar
python make_ics.py                       # no Google? → aayush-travel-2027.ics for iCloud/Outlook import
python build_seed.py photo.jpg …         # private offline preview for docs/ (gitignored)
```

## Event format

- **All-day:** `"start"` and `"end"` are the first and **last** day (inclusive). The script adds the day
  Google needs, because Google treats the end date as exclusive.
- **Timed (flights):** local times plus an IANA zone at each end (`startTz`, `endTz`). Reminders default
  to 24 h and 3 h before.
- Optional fields: `person` (aayush, amrita, ahana or family), `kind` (travel, activity, milestone,
  deadline or school), `invite` (true sends it to the work calendar), and
  `recurrence` (e.g. `["RRULE:FREQ=YEARLY"]`).
- `id` must be unique and stay stable. It is the dedupe key (`extendedProperties.private.tripId`).

The script **refuses to sync** a file with a duplicate id, a bad zone, or an event that ends before it
starts. It reports the problem instead of guessing a fix.

## Adding trips later

Add the trip to `trips.json` with a new `id`, then run `python sync.py`. Amrita can also add events in
the web app or in Google Calendar directly. Those are never pruned, because only events with a `tripId`
that has left the file are deleted.
