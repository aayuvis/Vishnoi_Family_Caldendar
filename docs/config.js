// Public settings for the Vishnoi Family Calendar. Nothing private goes here — this repo is public.
// Family data lives in Google Calendar and is only loaded after someone signs in.
window.FAMILY_CONFIG = {
  // OAuth 2.0 Client ID (type "Web application") from Google Cloud Console.
  // Authorised JavaScript origin: https://aayuvis.github.io   — see README › Web app.
  googleClientId: "",

  homeTz: "America/Los_Angeles",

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
