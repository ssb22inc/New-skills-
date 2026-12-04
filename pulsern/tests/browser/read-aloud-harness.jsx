/* The real read-aloud hook, mounted in a real browser (driven by
   tests/read-aloud-hook.test.js). The page stands in for the two things a
   test must control:
   - the voice route: every request waits until the test answers it;
   - the audio element: it records what it was asked to play. With
     strict = true it behaves like Safari/iOS, where an element may make
     sound only if it was first played during a user gesture. A test ends a
     clip by hand.
   Everything else is the shipped code. window.T is the test's handle. */
import React from "react";
import { createRoot } from "react-dom/client";
import * as mod from "../../src/read-aloud.jsx";
import { ExhibitTabs } from "../../src/exhibit-tabs.jsx";

const SILENT_PREFIX = "data:audio/wav";
const env = { gesture: false, strict: false, refuseUnlock: false, speechFail: false, played: [], elements: [], spoken: [] };

/* The number of samples in a base64 WAV data URL (its data chunk length). */
function wavSamples(url) {
  const bin = atob(String(url).split(",")[1] ?? "");
  const at = bin.indexOf("data");
  if (at < 0) return 0;
  return (bin.charCodeAt(at + 4) | (bin.charCodeAt(at + 5) << 8) | (bin.charCodeAt(at + 6) << 16) | (bin.charCodeAt(at + 7) << 24)) >>> 0;
}

class FakeAudio {
  constructor(src) { this.src = src ?? ""; this.paused = true; this.dataset = {}; this.playbackRate = 1; this.unlocked = false; env.elements.push(this); }
  play() {
    // Like a real decoder: a WAV with no samples cannot be played.
    if (String(this.src).startsWith(SILENT_PREFIX) && wavSamples(this.src) === 0) return Promise.reject(Object.assign(new Error("no samples"), { name: "NotSupportedError" }));
    if (env.hangPlay && !String(this.src).startsWith(SILENT_PREFIX)) return new Promise(() => {});
    if (env.failPlay && !String(this.src).startsWith(SILENT_PREFIX)) return Promise.reject(new Error("media"));
    if (env.strict && env.refuseUnlock && String(this.src).startsWith(SILENT_PREFIX)) return Promise.reject(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
    if (env.strict && !this.unlocked && !env.gesture) return Promise.reject(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
    this.unlocked = true;
    this.paused = false;
    if (!String(this.src).startsWith(SILENT_PREFIX)) env.played.push(this.src);
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  end() { this.paused = true; this.onended?.(); }
}
window.Audio = FakeAudio;

/* The device's voice, stood in for like a phone that has one: every
   utterance is recorded (the silent one a Listen tap queues to unlock
   speech is not), "starts" at once and "ends" after env.speechMs, unless
   cancelled. env.noDeviceVoice behaves like a device with no voice at all
   (the utterance fails before it starts). speechSynthesis itself cannot be
   replaced (it is a getter), so its methods are. */
let speakingNow = null, speechEpoch = 0, utteranceCount = 0;
try {
  const synth = window.speechSynthesis;
  const define = (name, value) => Object.defineProperty(synth, name, { configurable: true, writable: true, value });
  define("speak", (utterance) => {
    const text = String(utterance?.text ?? "");
    const mine = speechEpoch;
    const inGesture = env.gesture;   // read now: the call itself must be inside the tap
    if (inGesture && text) env.speechUnlocked = true;   // a speak() inside a tap unlocks speech for the page
    utterance._timer = setTimeout(() => {
      if (mine !== speechEpoch) return;
      if (text && env.failUtterance && ++utteranceCount === env.failUtterance) { utterance.onerror?.({ error: "synthesis-failed" }); return; }
      if (env.noDeviceVoice) { utterance.onerror?.({ error: "synthesis-failed" }); return; }
      /* Like Chrome on Android: speech needs the page to have had a tap
         (sticky user activation) when env.needsActivation is set. */
      if (text && env.needsActivation && !env.activated) { utterance.onerror?.({ error: "not-allowed" }); return; }
      /* Stricter: the FIRST speak() has to run inside the tap (env.gestureOnly),
         not merely after one; once one has, later parts may follow. A reader
         that waits before its first speak() fails here, as on Android Chrome. */
      if (text && env.gestureOnly && !inGesture && !env.speechUnlocked) { utterance.onerror?.({ error: "not-allowed" }); return; }
      if (text) env.spoken.push(text);
      speakingNow = utterance;
      utterance.onstart?.({});
      if (env.speechHang && text) return;
      utterance._end = setTimeout(() => { if (speakingNow === utterance) speakingNow = null; utterance.onend?.({}); }, text ? (env.speechMs ?? 200) : 0);
    }, 0);
  });
  define("cancel", () => {
    speechEpoch++;
    const u = speakingNow; speakingNow = null;
    if (u) { clearTimeout(u._end); u.onerror?.({ error: "interrupted" }); }
  });
  define("getVoices", () => (env.noDeviceVoice ? [] : [{ lang: "en-US", localService: true, name: "Test voice" }]));
} catch { /* not replaceable here */ }

/* The voice route, answered by the test. A request for the audio file
   itself (warming a clip) is not a voice-route call. */
let pending = [];
window.fetch = (url, init) => {
  if (!init?.body) return Promise.resolve({ ok: false, status: 404, blob: async () => new Blob() });
  const body = JSON.parse(init.body);
  return new Promise((resolve, reject) => {
    const entry = { body, reply: (status, data) => resolve({ ok: status >= 200 && status < 300, status, json: async () => data }) };
    const stop = () => {
      const at = pending.indexOf(entry);
      if (at >= 0) pending.splice(at, 1);
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    if (init.signal?.aborted) { stop(); return; }
    init.signal?.addEventListener("abort", stop, { once: true });
    pending.push(entry);
  });
};
const urlFor = (p) => `https://signed.example/${p.body.ref.id}/${p.body.seg}`;

/* Let React and every pending promise settle. */
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 10)); };

let reader = null;
/* voice: "ai" opts into the AI voice; left out, the hook uses the
   shipped default (VOICE). */
function Harness({ segments, itemKey, itemRef, voice }) {
  reader = mod.useReadAloud(segments, itemKey, itemRef, voice ? { voice } : undefined);
  return null;
}
let root = createRoot(document.getElementById("host"));
const player = () => env.elements.at(-1);

window.T = {
  env,
  async render(props) { root.render(<Harness {...props} />); await settle(); },
  /* A tap: the reader's method called inside a user gesture. */
  async tap(method) { env.gesture = true; env.activated = true; try { reader[method](); } finally { env.gesture = false; } await settle(); },
  async setPrefs(patch) { reader.setPrefs(patch); await settle(); },
  pending: () => pending.map((p) => p.body),
  /* Answer every waiting request. replies: { [seg]: [status, data] }, with
     "*" for the rest; data "url" means a signed link for that part. With
     hold: true the requests are kept back (answered later by release). */
  async answer(replies) {
    const now = pending.splice(0);
    for (const p of now) {
      const [status, data] = replies[p.body.seg] ?? replies["*"];
      p.reply(status, data === "url" ? { url: urlFor(p) } : data);
    }
    await settle();
  },
  held: [],
  hold() { this.held = pending.splice(0); },
  async releaseHeld() { for (const p of this.held.splice(0)) p.reply(200, { url: urlFor(p) }); await settle(); },
  /* Answer some of the held requests and keep the rest pending. */
  async answerHeld(replies) {
    const keep = [];
    for (const p of this.held.splice(0)) {
      const spec = replies[p.body.seg];
      if (!spec) { keep.push(p); continue; }
      const [status, data] = spec;
      p.reply(status, data === "url" ? { url: urlFor(p) } : data);
    }
    this.held.push(...keep);
    await settle();
  },
  async end() { player().end(); await settle(); },
  async gap(ms = 400) { await new Promise((r) => setTimeout(r, ms)); await settle(); },
  async unmount() { root.unmount(); await settle(); root = createRoot(document.getElementById("host")); },
  state: () => ({
    status: reader?.status, active: reader?.active, silent: reader?.silent, source: reader?.source, note: reader?.note, available: reader?.available, prefs: reader?.prefs,
    played: [...env.played], spoken: [...env.spoken], elements: env.elements.length, paused: player()?.paused ?? null,
  }),
  silent: () => ({ prefix: mod.SILENT.slice(0, 22), samples: wavSamples(mod.SILENT), emptySamples: wavSamples("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=") }),
  /* The bar a student sees for the reader as it is now. */
  async barText() {
    const bar = createRoot(document.getElementById("bar"));
    bar.render(<mod.ReadAloudBar reader={reader} />);
    await settle();
    const text = document.getElementById("bar").textContent;
    bar.unmount();
    return { text, notes: mod.NOTES };
  },
  /* Exhibits as rendered for a reader that is (or is not) on one of them. */
  async exhibits(active) {
    const tabs = [{ label: "Vitals", content: "BP 90/60" }, { label: "Labs", content: "K 2.9" }];
    const r = { status: active ? "playing" : "idle", active, isOn: (id) => id === active };
    root.render(<ExhibitTabs tabs={tabs} reader={r} />);
    await settle();
    return [...document.querySelectorAll("#host details")].map((d) => ({ open: d.open, className: d.className }));
  },
  closePanel(i) { document.querySelectorAll("#host details")[i].open = false; },
};
window.T.ready = true;
