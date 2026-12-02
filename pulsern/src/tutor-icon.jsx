import React from "react";

/* The AI Tutor mark: AI sparkle stars beside a lab test tube, drawn as
   plain SVG in the current text colour so it works on the teal pill and on
   the panel header, light or dim. Decorative: the words "AI Tutor" always
   sit beside it or in the button's label. */
export function TutorIcon({ size = 26, className = "" }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" focusable="false">
      {/* big sparkle */}
      <path d="M9 7c.9 4.9 2.9 7 8 8-5.1 1-7.1 3.1-8 8-.9-4.9-2.9-7-8-8 5.1-1 7.1-3.1 8-8Z" fill="currentColor" transform="translate(0 -1)" />
      {/* small sparkle */}
      <path d="M14.5 2.5c.4 2.1 1 2.8 3 3.2-2 .4-2.6 1.1-3 3.2-.4-2.1-1-2.8-3-3.2 2-.4 2.6-1.1 3-3.2Z" fill="currentColor" />
      {/* test tube */}
      <g transform="rotate(24 22 13)">
        <path d="M19.5 4v15a2.5 2.5 0 0 0 5 0V4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M18.2 4h7.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <path d="M19.5 15.5h5v3.5a2.5 2.5 0 0 1-5 0v-3.5Z" fill="currentColor" />
      </g>
    </svg>
  );
}
