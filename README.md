# Vishnoi Family Calendar

One shared calendar for the family: **Aayush's travel**, **Amrita's travel and key activities**, and
**Ahana's milestones** (contests, school breaks, wins). It's a web app in the spirit of Bizzing Schedule,
with a grown-up finish: a month view where trips run as single bars across their days, an agenda, Ahana's
milestones, an "at a glance" column (who's where, what's next, school days missed), the family crest, and four
themes (Ivory, Heritage, Slate, Midnight — in Settings).

| Part | What it is |
|---|---|
| [`docs/`](docs/) | The web app, served by GitHub Pages. It shows Month, Agenda and Ahana views, an "at a glance" column per person, shading for days Aayush is away, the "home cover" overlap, and `.ics` import and export. |
| [`travel-calendar/`](travel-calendar/) | `sync.py`: pushes `trips.json` and `family.json` into the shared Google calendars without creating duplicates, shares them with Amrita, and sends selected events as invites to the work calendar. |
| [`tools/`](tools/) | `check.mjs` runs a browser check of the app; `art/` paints the crest with Gemini. |

## Holidays

Major Hindu festivals (Diwali, Karwa Chauth, Holi, Raksha Bandhan, Janmashtami, Ganesh Chaturthi, Navratri,
Dussehra, Rath Yatra and more) and US holidays appear as icons on their day, with quiet rows in the agenda,
and can be toggled with the **Hindu** and **US** chips. US dates are computed by rule for any year. Hindu dates
follow the lunar calendar, so they are a table in [`docs/holidays.js`](docs/holidays.js) (2027–28). Add each new
year there and note where the US date differs from India's.

## The crest

Painted with Gemini (`tools/art/gen_crest.py`, no lettering; the motto is set in type). The quarters
show **Agra**'s marble dome, the **Konark** sun wheel for Odisha, **Bhopal**, the city of lakes, and
**California**'s golden poppy. At the centre, a **diya over an open book** stands for two IITians. In the
wreath, **German oak** (the years in Germany) and California poppies (where Ahana was born). On top sits
a compass star for the travellers. Motto: **प्रज्ञा · श्रम · स्नेह** (*Prajñā · Śrama · Sneha*):
*think wisely, work hard, care for one another*.

## Opening it: family PIN, no sign-in

Open **https://aayuvis.github.io/Vishnoi_Family_Caldendar/** and enter the family PIN. The device can
remember it. Everything loads: trips and Ahana's milestones.

**Editing for everyone:** paste the *family editing key* in ⚙️ Settings **once, on any device**. This is a
fine-grained GitHub token for **this repository only**, with permission **Contents: read and write**.
From then on, everyone with the PIN can add, change and delete events. Each save is encrypted in the
browser and committed to `docs/shared-data.enc.json` with a generic message, and the key travels inside
that encrypted file. Other devices pick changes up within ~90 s or on refresh. Revoke the token on
GitHub to switch editing off.

**What the PIN is and isn't:** it keeps casual visitors out. Because this repo is public and a 4-digit
PIN has only 10,000 combinations, a determined person could crack it offline (each guess is slowed by
1,000,000 PBKDF2 rounds). For real security, use a longer PIN, or make the repo private (GitHub Pages
from a private repo needs a paid plan).

## Privacy model (this repo is public)

- **Built-in data is encrypted.** `docs/family-data.enc.json` (photos, wins, starting events) and
  `docs/shared-data.enc.json` (live events) are AES-256-GCM, with a key derived from the PIN. To change
  the PIN, put it in `travel-calendar/passphrase.txt` (gitignored), run `build_seed.py`, delete
  `shared-data.enc.json` (the next save recreates it from the seed), and commit.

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
