/* Styles for the floating AI Tutor: the pill, the header mark, the three
   tabs, and the tutor tab. Appended after the toolkit styles in App.jsx so
   it refines them. Only existing design tokens (teal, ink, card, line…);
   every tap target is at least 44px. */
export const TUTOR_CSS = `
      /* ---- AI Tutor pill ---- */
      .fab.lab-fab{display:flex;align-items:center;justify-content:center;gap:0;padding:0;font-family:'Archivo',sans-serif}
      .fab.lab-fab.pill{border-radius:999px;gap:8px;padding:0 18px 0 14px;font-size:15px;font-weight:800;letter-spacing:.01em;white-space:nowrap}
      .fab.lab-fab .fab-label{line-height:1}
      .fab.lab-fab.parked{border-radius:22px}
      .fab.lab-fab.parked-right{justify-content:flex-start;padding-left:9px}
      .fab.lab-fab.parked-left{justify-content:flex-end;padding-right:9px}
      /* ---- header + tabs ---- */
      .tk-title{display:flex;align-items:center;gap:8px}
      .tk-title .tk-mark{flex:none;color:var(--btn-ink);background:var(--teal);border-radius:50%;padding:5px;box-sizing:content-box;width:26px;height:26px}
      .tk-tabs{grid-template-columns:1.25fr 1fr .8fr}
      .tk-tab:focus-visible,.tt button:focus-visible,.tt-input:focus-visible{outline:3px solid var(--accent-ink);outline-offset:2px}
      .tk-body.is-tutor{display:flex;flex-direction:column;overflow:hidden;padding-bottom:0}
      .tk-tutor{flex:1;min-height:0;display:flex;flex-direction:column}
      /* ---- tutor tab ---- */
      .tt{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px}
      .tt-thread{flex:1;min-height:96px;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:12px;padding:2px 0 4px}
      .tt-empty{margin:auto 0;padding:18px 4px;text-align:center}
      .tt-empty-title{font-size:18px;font-weight:800;color:var(--ink);letter-spacing:-.01em}
      .tt-empty-body{font-size:14px;line-height:1.55;color:var(--muted);margin-top:6px;max-width:30ch;margin-left:auto;margin-right:auto}
      .tt-msg{position:relative;max-width:94%;border-radius:16px;padding:12px 14px;font-size:15px;line-height:1.55}
      .tt-msg.you{align-self:flex-end;background:var(--teal);color:var(--btn-ink);border-bottom-right-radius:5px}
      .tt-msg.tutor{align-self:flex-start;background:var(--surface);border:1px solid var(--line);color:var(--ink);border-bottom-left-radius:5px}
      .tt-msg.tutor.hint{border-left:4px solid var(--teal)}
      .tt-tag{font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--accent-ink);margin-bottom:4px}
      .tt-text{white-space:pre-wrap;overflow-wrap:anywhere}
      .tt-speaker{display:inline-flex;align-items:center;gap:8px;min-width:44px;min-height:44px;margin:2px 0 -10px -12px;padding:0 10px;border:none;background:transparent;color:var(--muted);border-radius:12px;cursor:pointer}
      .tt-speaker.on{color:var(--accent-ink)}
      .tt-speaker:hover{background:var(--bar-bg)}
      .tt-typing{display:flex;gap:5px;align-items:center;padding:14px 16px}
      .tt-typing span{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:ttDot 1s ease-in-out infinite}
      .tt-typing span:nth-child(2){animation-delay:.15s}.tt-typing span:nth-child(3){animation-delay:.3s}
      @keyframes ttDot{0%,80%,100%{opacity:.3;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
      .tt-wave{display:inline-flex;align-items:center;gap:3px;height:18px}
      .tt-wave i{display:block;width:3px;height:6px;border-radius:2px;background:currentColor;animation:ttWave .9s ease-in-out infinite}
      .tt-wave i:nth-child(2){animation-delay:.1s}.tt-wave i:nth-child(3){animation-delay:.2s}.tt-wave i:nth-child(4){animation-delay:.3s}.tt-wave i:nth-child(5){animation-delay:.4s}
      @keyframes ttWave{0%,100%{height:5px}50%{height:16px}}
      .tt-error{font-size:14px;line-height:1.5;color:var(--danger-ink);background:var(--no-bg);border:1px solid var(--no-line);border-radius:12px;padding:10px 12px}
      .tt-capped{border:1px solid var(--line);border-radius:14px;background:var(--surface);padding:14px;text-align:center}
      .tt-capped-title{font-weight:800;color:var(--ink);font-size:15px}
      .tt-capped-body{font-size:14px;color:var(--muted);margin-top:2px}
      .tt-plans{margin-top:10px}
      .tt-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
      .tt-actions .btn{margin:0;min-height:48px;font-size:15px}
      .tt-actions .btn:disabled{opacity:.45;cursor:not-allowed}
      .tt-note{font-size:13px;line-height:1.45;color:var(--muted);text-align:center;margin-top:-2px}
      .tt-cap{min-height:34px}
      .tt-cap-line{font-size:13px;color:var(--muted);margin-bottom:6px}
      .tt-cap-line strong{color:var(--accent-ink);font-weight:800}
      .tt-cap-pad{visibility:hidden}
      .tt-bar{height:6px;border-radius:99px;background:var(--bar-bg);overflow:hidden}
      .tt-bar span{display:block;height:100%;background:var(--teal);border-radius:99px;transition:width .35s ease}
      .tt-listening{display:flex;align-items:center;gap:10px;font-size:14px;font-weight:700;color:var(--accent-ink)}
      .tt-compose{display:flex;align-items:center;gap:8px;padding:8px 0 4px;border-top:1px solid var(--line)}
      .tt-input{flex:1;min-width:0;min-height:48px;border:1.5px solid var(--line);border-radius:14px;background:var(--card);color:var(--ink);font:inherit;font-size:16px;padding:0 14px}
      .tt-input::placeholder{color:var(--muted);opacity:1}
      .tt-input:disabled{opacity:.55}
      .tt-send,.tt-mic{flex:none;width:48px;height:48px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
      .tt-send{border:1.5px solid var(--line);background:var(--card);color:var(--accent-ink)}
      .tt-send:disabled{opacity:.4;cursor:not-allowed}
      .tt-mic{border:none;background:var(--teal);color:var(--btn-ink)}
      .tt-mic.on{box-shadow:0 0 0 4px var(--pick-bg),0 0 0 6px var(--teal)}
      .tt-mic:disabled{opacity:.45;cursor:not-allowed}
      .tt-guest{justify-content:center;text-align:center;padding:24px 8px}
      .tt-guest-title{font-size:18px;font-weight:800;color:var(--ink)}
      .tt-guest-body{font-size:14px;line-height:1.55;color:var(--muted);margin:8px auto 14px;max-width:32ch}
      @media (max-width:760px){
        .lab-drawer.toolkit{bottom:var(--tk-kb,0px);height:min(80vh,680px,calc(var(--tk-vh,100vh) - 8px))}
      }
      @media (prefers-reduced-motion:reduce){.tt-typing span,.tt-wave i{animation:none}.tt-bar span{transition:none}}
`;
