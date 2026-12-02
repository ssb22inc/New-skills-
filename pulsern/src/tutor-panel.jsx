import React, { useCallback, useEffect, useRef, useState } from "react";
import { MAX_HINT_LEVEL, TUTOR_LIMITS, capLine } from "./tutor-core.js";
import { useTutorContextValue } from "./tutor-context.js";

/* The AI Tutor tab of the floating toolkit.

   Flow: the student taps "Hint" and gets a nudge that does not name the
   answer. "Another hint" is stronger each time (three levels). "Show me"
   gives the full explanation and the answer. Typing or speaking a question
   asks in the context of the item on screen. Every send is one message on
   the daily cap, which the SERVER counts and enforces (api/_tutor.js); this
   file only displays it.

   Voice uses the phone's own speech recognition (mic) and speech synthesis
   (speaker on a reply). No audio leaves the device through us, and nothing
   is read aloud unless the student taps the speaker. */

const SpeechRec = () => (typeof window === "undefined" ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null);
const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";

const ERRORS = {
  network: "I couldn't reach the tutor. Check your connection and try again. That didn't use a message.",
  auth: "Sign in again to keep using AI Tutor.",
  busy: "The tutor is busy right now. Try again in a moment. That didn't use a message.",
  mic: "The microphone is blocked. Allow it in your browser settings, or type your question.",
  heard: "I didn't catch that. Tap the mic and try again, or type it.",
};

function Mic({ on }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
function Speaker({ on }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor" />
      <path d={on ? "M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" : "M15.5 9.5a3.5 3.5 0 0 1 0 5"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
function Send() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 12 20 4l-4 16-4.5-6.5L4 12Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

export function TutorPanel({ send, guest = false, onGuestSignIn, onPlans, active = true, open = true }) {
  const ctx = useTutorContextValue();
  const [turns, setTurns] = useState([]);       // {id, who: "you"|"tutor", text, kind}
  const [hints, setHints] = useState(0);        // hints given for this item
  const [shown, setShown] = useState(false);    // Show me used for this item
  const [usage, setUsage] = useState(null);     // {used, cap, left, paid} from the server
  const [capped, setCapped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [input, setInput] = useState("");
  const [listening, setListening] = useState(false);
  const [speakingId, setSpeakingId] = useState(null);
  const [voice] = useState(() => ({ mic: !!SpeechRec(), speaker: canSpeak() }));
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const recRef = useRef(null);
  const idRef = useRef(0);
  const itemKey = ctx ? `${ctx.kind}:${ctx.stem}` : "";

  const applyUsage = useCallback((u) => { setUsage(u); setCapped(!u.paid && u.left <= 0); }, []);
  const stopSpeaking = useCallback(() => {
    try { window.speechSynthesis?.cancel(); } catch { /* no speech engine */ }
    setSpeakingId(null);
  }, []);
  const stopListening = useCallback(() => {
    try { recRef.current?.abort?.(); } catch { /* already stopped */ }
    recRef.current = null;
    setListening(false);
  }, []);

  /* A new item starts a fresh thread: the hints are for that item. */
  useEffect(() => {
    setTurns([]); setHints(0); setShown(false); setError(""); setInput("");
    stopSpeaking(); stopListening();
  }, [itemKey, stopSpeaking, stopListening]);

  /* Closing the toolkit or leaving the tab stops the voice. */
  useEffect(() => {
    if (!open || !active) { stopSpeaking(); stopListening(); }
  }, [open, active, stopSpeaking, stopListening]);
  useEffect(() => () => { stopSpeaking(); stopListening(); }, [stopSpeaking, stopListening]);

  /* Where the student stands on today's messages (does not use one). */
  useEffect(() => {
    if (guest || !open || !active) return undefined;
    let live = true;
    send({ mode: "usage" }).then((r) => { if (live && r?.usage) applyUsage(r.usage); }).catch(() => {});
    return () => { live = false; };
  }, [send, guest, open, active, applyUsage]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy, error]);

  const payloadQuestion = (mode) => {
    if (!ctx) return null;
    const reveal = ctx.answered || mode === "show";
    const q = { kind: ctx.kind, type: ctx.type, stem: ctx.stem, options: ctx.options, selected: ctx.selected, answered: ctx.answered };
    if (reveal) { q.answer = ctx.answer; q.rationale = ctx.rationale; } else { q.guard = ctx.guard; }
    return q;
  };

  const run = async (mode, { level = 1, message = "", shownAs } = {}) => {
    if (busy || capped) return;
    setError("");
    const mine = message ? [{ id: ++idRef.current, who: "you", text: message, kind: "ask" }] : [];
    const history = turns.slice(-TUTOR_LIMITS.turns).map((t) => ({ who: t.who === "you" ? "student" : "tutor", text: t.text }));
    if (mine.length) setTurns((t) => [...t, ...mine]);
    setBusy(true);
    try {
      const r = await send({ mode, level, message, question: payloadQuestion(mode), turns: history });
      if (r.usage) applyUsage(r.usage);
      setTurns((t) => [...t, { id: ++idRef.current, who: "tutor", text: r.text, kind: shownAs ?? mode }]);
      if (mode === "hint") setHints((h) => Math.max(h, level));
      if (mode === "show") setShown(true);
    } catch (e) {
      if (e.status === 429) { setCapped(true); if (e.usage) setUsage(e.usage); }
      else setError(e.status === 401 ? ERRORS.auth : e.status === 502 || e.status === 503 ? ERRORS.busy : ERRORS.network);
    } finally {
      setBusy(false);
    }
  };

  const askHint = () => run("hint", { level: Math.min(MAX_HINT_LEVEL, hints + 1) });
  const askShow = () => run("show");
  const submit = () => {
    const message = input.trim();
    if (!message || busy || capped) return;
    setInput("");
    run("ask", { message });
  };

  const toggleMic = () => {
    if (listening) { stopListening(); return; }
    const Rec = SpeechRec();
    if (!Rec || capped) return;
    stopSpeaking();
    setError("");
    const rec = new Rec();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let text = "";
      for (let i = 0; i < e.results.length; i += 1) text += e.results[i][0]?.transcript ?? "";
      setInput(text.slice(0, TUTOR_LIMITS.message));
    };
    rec.onerror = (e) => {
      setListening(false);
      setError(e.error === "not-allowed" || e.error === "service-not-allowed" ? ERRORS.mic : e.error === "no-speech" || e.error === "aborted" ? (e.error === "aborted" ? "" : ERRORS.heard) : ERRORS.heard);
    };
    rec.onend = () => { setListening(false); recRef.current = null; inputRef.current?.focus(); };
    recRef.current = rec;
    try { rec.start(); setListening(true); } catch { setListening(false); setError(ERRORS.mic); }
  };

  const speak = (t) => {
    if (speakingId === t.id) { stopSpeaking(); return; }
    stopSpeaking();
    try {
      const u = new window.SpeechSynthesisUtterance(t.text);
      u.lang = "en-US";
      u.onend = () => setSpeakingId((id) => (id === t.id ? null : id));
      u.onerror = u.onend;
      setSpeakingId(t.id);
      window.speechSynthesis.speak(u);
    } catch { setSpeakingId(null); }
  };

  if (guest) {
    return (
      <div className="tt tt-guest">
        <p className="tt-guest-title">AI Tutor is part of your free account</p>
        <p className="tt-guest-body">Get a hint on any question, then the full explanation when you want it. Labs stays open here.</p>
        {onGuestSignIn && <button type="button" className="btn tt-primary" onClick={onGuestSignIn}>Create a free account</button>}
      </div>
    );
  }

  const metered = usage && !usage.paid;
  const pct = metered ? Math.round((usage.left / usage.cap) * 100) : 0;
  const noItem = !ctx;
  const maxed = hints >= MAX_HINT_LEVEL;
  const lockedOut = busy || capped;
  const last = turns[turns.length - 1];

  return (
    <div className="tt">
      <div className="tt-thread" ref={listRef} role="log" aria-live="polite" aria-label="AI Tutor conversation">
        {turns.length === 0 && (
          <div className="tt-empty">
            {noItem
              ? <><p className="tt-empty-title">Open me on any question</p><p className="tt-empty-body">I'll see the question you're on. You can still ask me anything about NCLEX topics below.</p></>
              : <><p className="tt-empty-title">Stuck on this one?</p><p className="tt-empty-body">I'll start with a hint, not the answer. Tap Show me whenever you want the full explanation.</p></>}
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className={t.who === "you" ? "tt-msg you" : "tt-msg tutor" + (t.kind === "hint" ? " hint" : "")}>
            {t.who === "tutor" && t.kind === "hint" && <p className="tt-tag">Hint</p>}
            {t.who === "tutor" && t.kind === "show" && <p className="tt-tag">Explanation</p>}
            <p className="tt-text">{t.text}</p>
            {t.who === "tutor" && voice.speaker && (
              <button type="button" className={"tt-speaker" + (speakingId === t.id ? " on" : "")} onClick={() => speak(t)}
                aria-pressed={speakingId === t.id} aria-label={speakingId === t.id ? "Stop reading aloud" : "Read this reply aloud"}>
                <Speaker on={speakingId === t.id} />
                {speakingId === t.id && <span className="tt-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
              </button>
            )}
          </div>
        ))}
        {busy && <div className="tt-msg tutor tt-typing" role="status" aria-label="AI Tutor is thinking"><span /><span /><span /></div>}
        {error && <p className="tt-error" role="alert">{error}</p>}
        {capped && (
          <div className="tt-capped" role="status">
            <p className="tt-capped-title">You've used today's free messages</p>
            <p className="tt-capped-body">They come back tomorrow. Labs is still open.</p>
            {onPlans && <button type="button" className="btn ghost tt-plans" onClick={onPlans}>See plans</button>}
          </div>
        )}
      </div>

      <div className="tt-actions">
        <button type="button" className="btn ghost tt-hint" onClick={askHint} disabled={lockedOut || noItem || maxed || shown}>
          {hints === 0 ? "Give me a hint" : "Another hint"}
        </button>
        <button type="button" className="btn tt-show" onClick={askShow} disabled={lockedOut || noItem || shown}>Show me</button>
      </div>
      {maxed && !shown && <p className="tt-note">That was the strongest hint. Tap Show me for the full explanation.</p>}
      {last?.kind === "show" && <p className="tt-note">Ask a follow-up below if any part isn't clear.</p>}

      <div className="tt-cap">
        {metered ? (
          <>
            <p className="tt-cap-line" id="tt-cap-line"><strong>{usage.left}</strong> of {usage.cap} free messages left today</p>
            <div className="tt-bar" role="progressbar" aria-labelledby="tt-cap-line" aria-valuemin={0} aria-valuemax={usage.cap} aria-valuenow={usage.left} aria-valuetext={capLine(usage)}>
              <span style={{ width: `${pct}%` }} />
            </div>
          </>
        ) : <p className="tt-cap-line tt-cap-pad">&nbsp;</p>}
      </div>

      {listening && <p className="tt-listening" role="status"><span className="tt-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span> Listening…</p>}
      <form className="tt-compose" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input ref={inputRef} className="tt-input" value={input} onChange={(e) => setInput(e.target.value)} maxLength={TUTOR_LIMITS.message}
          placeholder="Ask AI Tutor" aria-label="Ask AI Tutor" enterKeyHint="send" disabled={capped} autoComplete="off" />
        <button type="submit" className="tt-send" aria-label="Send" disabled={lockedOut || !input.trim()}><Send /></button>
        {voice.mic && (
          <button type="button" className={"tt-mic" + (listening ? " on" : "")} onClick={toggleMic} disabled={capped && !listening}
            aria-pressed={listening} aria-label={listening ? "Stop listening" : "Ask by voice"}><Mic on={listening} /></button>
        )}
      </form>
    </div>
  );
}
