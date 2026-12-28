/* Free-test results upsell. Static hub page, so this is plain JS rather
   than a Next.js client component. Posts to /api/leads. */
(function () {
  const root = document.getElementById("free-test-upsell");
  if (!root) return;

  const scoreInput = root.querySelector("[data-score]");
  const total = 20;
  const missedInputs = [...root.querySelectorAll("[data-missed]")];
  const card = root.querySelector("[data-upsell-card]");
  const scoreLabel = root.querySelector("[data-score-label]");
  const pills = root.querySelector("[data-missed-pills]");
  const form = root.querySelector("[data-lead-form]");
  const emailInput = root.querySelector("[data-lead-email]");
  const companyInput = root.querySelector("[data-lead-company]");
  const submitBtn = root.querySelector("[data-lead-submit]");
  const errorEl = root.querySelector("[data-lead-error]");
  const successEl = root.querySelector("[data-lead-success]");
  const passLink = root.querySelector("[data-free-pass]");

  function missedCategories() {
    return missedInputs.filter((input) => input.checked).map((input) => input.value);
  }

  function currentScore() {
    const raw = Number(scoreInput?.value);
    if (!Number.isFinite(raw)) return 0;
    return Math.max(0, Math.min(total, Math.round(raw)));
  }

  function renderCard() {
    const score = currentScore();
    const missed = missedCategories();
    if (scoreLabel) scoreLabel.textContent = `You scored ${score} / ${total}`;
    if (pills) {
      pills.replaceChildren();
      if (missed.length) {
        const label = document.createElement("span");
        label.className = "upsell-focus-label";
        label.textContent = "Focus areas:";
        pills.append(label);
        for (const category of missed) {
          const pill = document.createElement("span");
          pill.className = "upsell-pill";
          pill.textContent = category;
          pills.append(pill);
        }
      }
    }
    if (card) card.hidden = false;
  }

  scoreInput?.addEventListener("input", renderCard);
  scoreInput?.addEventListener("change", renderCard);
  missedInputs.forEach((input) => input.addEventListener("change", renderCard));

  passLink?.addEventListener("click", () => {
    if (window.posthog?.capture) {
      window.posthog.capture("clicked_start_free_pass", { location: "free_test_upsell_card" });
    }
  });

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = String(emailInput?.value ?? "").trim();
    if (!email) return;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending...";
    }
    if (errorEl) errorEl.hidden = true;
    try {
      const response = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          source: "free_nclex_practice_test",
          score: currentScore(),
          total,
          missedCategories: missedCategories(),
          company: String(companyInput?.value ?? ""),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not send your drill right now.");
      if (form) form.hidden = true;
      if (successEl) successEl.hidden = false;
      if (window.posthog?.capture) {
        window.posthog.capture("captured_free_test_lead", {
          score: currentScore(),
          total,
          missed_count: missedCategories().length,
        });
      }
    } catch (err) {
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent = err instanceof Error ? err.message : "Something went wrong. Please try again.";
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Send My Weak-Area Drill";
      }
    }
  });

  renderCard();
})();
