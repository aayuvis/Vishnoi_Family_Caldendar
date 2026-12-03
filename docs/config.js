// Public settings for the Vishnoi Family Calendar. Nothing private goes here — this repo is public.
window.FAMILY_CONFIG = {
  // OAuth 2.0 Client ID (type "Web application") from Google Cloud Console.
  // Authorised JavaScript origin: https://aayuvis.github.io   — see README › Web app.
  googleClientId: "",

  homeTz: "America/Los_Angeles",

  // Shared editing, no sign-in: after the family PIN, everyone reads and writes this file. It is encrypted
  // in the browser, so the public repo holds only ciphertext. Writes use the family editing key (a GitHub
  // token for THIS repo only, Contents: read & write), entered once in ⚙️ Settings and kept inside the file.
  share: { repo: "aayuvis/Vishnoi_Family_Caldendar", branch: "claude/shared-travel-calendar-s1elt6", path: "docs/shared-data.enc.json" },

  // Google calendars the app reads and writes, and whose they are by default.
  // An event's own extendedProperties.private.person (set by the app and sync.py) wins.
  calendars: {
    "Aayush Travel": { person: "aayush", kind: "travel" },
    "Vishnoi Family": { person: "family", kind: "activity" },
  },

  people: {
    aayush: { name: "Aayush", emoji: "✈️" },
    amrita: { name: "Amrita", emoji: "🌸" },
    ahana:  { name: "Ahana",  emoji: "🌟" },
    family: { name: "Family", emoji: "🏠" },
  },
};
