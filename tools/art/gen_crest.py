#!/usr/bin/env python3
"""Paint the Vishnoi family crest with a Gemini image model.

    python3 tools/art/gen_crest.py            # all variants → tools/art/raw/ (gitignored)
    python3 tools/art/gen_crest.py --only a,c

Key: $GKEY_FILE or /root/.gkey — never in the repo, never printed. No lettering in the
painting: the motto is set in real type by the app, so it can't be misspelled.
"""
import base64, json, os, sys, time, urllib.request, concurrent.futures as cf

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw"); os.makedirs(RAW, exist_ok=True)
KEY = open(os.environ.get("GKEY_FILE", "/root/.gkey")).read().strip()
MODELS = ["gemini-3-pro-image", "gemini-3.1-flash-image", "gemini-2.5-flash-image"]

BASE = ("A refined, original heraldic coat of arms for an Indian family whose story runs from Agra, Odisha and Bhopal "
        "through Germany to California. Premium engraved-and-gilded emblem, the quality of an old private bank or a "
        "palace hotel crest. Centred, symmetrical, whole emblem visible with generous margin, on a perfectly plain flat "
        "warm ivory background (#FAF7F1), no shadow on the background, no frame, no border. "
        "THE SHIELD is quartered, each quarter a different heritage, all in antique gold on deep colours: "
        "upper-left on oxblood maroon — the silhouette of a white-marble Mughal dome with a pointed arch and two slim minarets "
        "(Agra); upper-right on midnight navy — an ornate Konark-style stone chariot wheel with spokes, a sun wheel (Odisha); "
        "lower-left on midnight navy — gentle wavy lines of a lake with a small crescent moon above (Bhopal, the city of lakes); "
        "lower-right on oxblood maroon — a California golden poppy flower. "
        "In the centre of the shield a small round gold medallion holding an open book with a small oil-lamp (diya) flame "
        "rising above it — the lamp of learning, for two engineers. "
        "Above the shield a simple gold coronet with a small eight-point compass star on top (the travellers). "
        "Instead of mantling, the shield is cradled by a wreath: German oak leaves and acorns on the left side, and "
        "California poppy stems on the right, both in gold. "
        "Beneath the shield an empty, blank, curling maroon ribbon scroll edged in gold. "
        "Palette strictly: antique gold, oxblood maroon, midnight navy, marble white, ivory. Crisp, mature, understated, timeless. "
        "ABSOLUTELY NO TEXT anywhere: no letters, no words, no monograms, no numbers, nothing written on the ribbon, "
        "no watermark, no signature. No people, no animals, no faces, no flags.")
JOBS = {
    "f1": BASE + " Style: rich painted enamel and gold, like a cloisonné badge, subtle metallic highlights.",
    "f2": BASE + " Style: rich painted enamel and gold, like a cloisonné badge, subtle metallic highlights, slightly more ornate wreath.",
    "h1": BASE + " Style: fine copperplate engraving lines with real gold-leaf gilding, slightly embossed.",
    "h2": BASE + " Style: rich painted enamel and gold, like a cloisonné badge, subtle metallic highlights.",
    "h3": BASE + " Style: modern refined vector heraldry, clean precise shapes, gentle metallic gradients, brand-mark quality.",
}


def call(model, prompt):
    body = {"contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": "1:1"}}}
    req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                                 data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "x-goog-api-key": KEY})
    with urllib.request.urlopen(req, timeout=240) as r:
        d = json.load(r)
    for c in d.get("candidates", []):
        for p in c.get("content", {}).get("parts", []):
            if "inlineData" in p:
                return base64.b64decode(p["inlineData"]["data"])
    raise RuntimeError("no image: " + json.dumps(d)[:200])


def run(name):
    msg = ""
    for i in range(4):
        m = MODELS[i % len(MODELS)]
        try:
            open(os.path.join(RAW, f"crest-{name}.png"), "wb").write(call(m, JOBS[name]))
            return f"{name}: ok ({m})"
        except Exception as e:
            msg = str(e)[:160]; time.sleep(4 + 6 * i)
    return f"{name}: FAILED — {msg}"


if __name__ == "__main__":
    only = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--only=")), None)
    names = only.split(",") if only else ["f1", "f2"]
    with cf.ThreadPoolExecutor(3) as ex:
        for line in ex.map(run, names):
            print(line, flush=True)
