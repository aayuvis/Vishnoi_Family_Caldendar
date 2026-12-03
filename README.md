# Vishnoi Family Calendar

One shared calendar for the family: **Aayush's travel**, **Amrita's travel and key activities**, and
**Ahana's milestones** (contests, school breaks, wins). It's a web app in the spirit of Bizzing Schedule,
with a grown-up finish: four themes, a family crest and a photo banner.

| Part | What it is |
|---|---|
| [`docs/`](docs/) | The web app, served by GitHub Pages. It shows Month, Agenda and Ahana views, a "right now" card per person, shading for days Aayush is away, the "home cover" overlap, and `.ics` import and export. |
| [`travel-calendar/`](travel-calendar/) | `sync.py`: pushes `trips.json` and `family.json` into the shared Google calendars without creating duplicates, shares them with Amrita, and sends selected events as invites to the work calendar. |
| [`tools/`](tools/) | `check.mjs` runs a browser check of the app; `art/` paints the crest with Gemini. |

## The crest

Painted with Gemini (`tools/art/gen_crest.py`, no lettering; the motto is set in type). The quarters
show **Agra**'s marble dome, the **Konark** sun wheel for Odisha, **Bhopal**, the city of lakes, and
**California**'s golden poppy. At the centre, a **diya over an open book** stands for two IITians. In the
wreath, **German oak** (the years in Germany) and California poppies (where Ahana was born). On top sits
a compass star for the travellers. Motto: **प्रज्ञा · श्रम · स्नेह** (*Prajñā · Śrama · Sneha*):
*think wisely, work hard, care for one another*.

## Privacy model (this repo is public)

- **Your trips, Ahana's milestones and the photos are built in, encrypted.** `docs/family-data.enc.json`
  is AES-256-GCM ciphertext. The site asks once for the **family passphrase** and can remember it on
  that device. To change the data or the passphrase, edit `trips.json`/`family.json` (or
  `travel-calendar/passphrase.txt`), run `python travel-calendar/build_seed.py photo.jpg@"x% y%" …`,
  then commit the new `.enc.json`.

- **No family data is committed.** Trips, Ahana's items, photos, e-mail addresses and keys are all
  gitignored. Only `*.example.json` files show the format.
- **The data lives in Google Calendar**, in two calendars both parents can edit: *Aayush Travel* and
  *Vishnoi Family*. The public site is just code. Nothing shows until someone signs in with a Google
  account that has access.
- **Photos** are added in ⚙️ Settings and stay in that device's browser. They are never uploaded.
- The work e-mail for invites is stored on the device (app) or in the gitignored `settings.json` (sync).

## Who can change what

| | Aayush | Amrita |
|---|---|---|
| Aayush Travel calendar | owner | **writer** (add, change, delete) |
| Vishnoi Family calendar | owner | **writer** |
| Web app | signs in with Google | signs in with Google: same view, same edits |

Both people can also edit straight in the Google Calendar app on their phones. The web app shows the
same events.

## Setup (once, ~10 minutes)

1. **Google Cloud project.** Enable the *Google Calendar API*. On the *OAuth consent screen*, add both
   Google accounts as **test users**.
2. **For `sync.py`:** create an OAuth client of type **Desktop** and save it as
   `travel-calendar/credentials.json`. Then:
   ```bash
   cd travel-calendar && pip install google-api-python-client google-auth-oauthlib google-auth-httplib2
   python sync.py --dry-run                                     # preview
   python sync.py --share AMRITA_EMAIL --role writer    # Aayush Travel + share
   python sync.py --file family.json --share AMRITA_EMAIL --role writer   # Vishnoi Family + share
   ```
   Amrita gets an e-mail from Google for each calendar and must accept it.
3. **For the web app:** create an OAuth client of type **Web application**, with authorised JavaScript
   origin `https://aayuvis.github.io`. Paste its client ID into `docs/config.js` → `googleClientId`. A
   client ID is not a secret.

## Work-calendar invites (select events only)

Mark an event `"invite": true` in `trips.json` / `family.json`, or tick **📤 Send to work calendar** in
the app. `sync.py` adds the work address (from `settings.json`) as a guest and Google sends an invite,
which lands in the work calendar whatever system it runs on. A re-run sends nothing new. Changing a
flight sends one update. Unticking it sends a cancellation. The work calendar itself is never written to.

## Verify

```bash
cd travel-calendar && python -m unittest test_sync -v   # times, ranges, no duplicates, prune, share, invites
python travel-calendar/build_seed.py && node tools/check.mjs   # the app in Chromium, desktop + phone
```
