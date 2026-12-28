import React from "react";

function trackFreePassClick(location) {
  if (typeof window !== "undefined" && window.posthog?.capture) {
    window.posthog.capture("clicked_start_free_pass", { location });
  }
}

export default function HeroSection({ children, freePassHref = "/app/sign-up" }) {
  return (
    <div>
      {/* Standing copy rule: Sheldon is described as a working hospital RN.
          The zip eyebrow also names Cardiac / Neuro / Ortho; flag before merge. */}
      <div className="land-eyebrow">Built by a working hospital RN • Cardiac / Neuro / Ortho</div>
      <h1>Walk into the NCLEX-RN ready—not just hoping.</h1>
      <p className="land-lead">
        Get a daily adaptive study plan, tougher-than-test-day rationales, and
        Next-Gen bow-tie practice in one place. Try it free for 7 days—no credit
        card, nothing auto-renews.
      </p>
      {children}
      <div className="land-actions">
        <a
          className="land-button"
          href={freePassHref}
          onClick={() => trackFreePassClick("hero_primary")}
        >
          Start Your 7-Day Free Pass
        </a>
        <a className="land-button secondary" href="/free-nclex-practice-test/">
          Try 20 Free Questions (No Account)
        </a>
      </div>
      <p className="land-note">No card • No auto-renew • Full adaptive plan & NGN practice</p>
      <div className="land-trust" aria-label="Why students start here">
        <div>
          <p className="land-trust-title">Working RN Built</p>
          <p>Bedside judgment, not recycled fluff</p>
        </div>
        <div>
          <p className="land-trust-title">No Card, No Auto-Renew</p>
          <p>7 full days with zero surprise charges</p>
        </div>
        <div>
          <p className="land-trust-title">NGN + Traditional Format</p>
          <p>Prioritization, pharm, dosage & bow-tie items</p>
        </div>
        <div>
          <p className="land-trust-title">Transparent Pricing</p>
          <p>Paid plans start at $99. See pricing for each window.</p>
        </div>
      </div>
    </div>
  );
}
