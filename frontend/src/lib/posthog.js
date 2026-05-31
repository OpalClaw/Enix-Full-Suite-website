// =============================================================================
// PostHog browser init (product analytics + session replay)
// =============================================================================
// Initializes PostHog from Vite env (VITE_POSTHOG_KEY / VITE_POSTHOG_HOST).
// Guards:
//   • No-ops when the key is unset (local/dev or self-host without analytics).
//   • Respects Do-Not-Track — opts out entirely when navigator.doNotTrack is on.
//   • Session replay MASKS PII: all inputs are masked by default, and any
//     element carrying the `ph-no-capture` class is never recorded.
//
// Usage: call initPostHog() once at app entry, then import { posthog } anywhere.
// =============================================================================
import posthog from "posthog-js";

let initialized = false;

function doNotTrackEnabled() {
  if (typeof navigator === "undefined" && typeof window === "undefined") return false;
  const dnt =
    (typeof navigator !== "undefined" &&
      (navigator.doNotTrack || navigator.msDoNotTrack)) ||
    (typeof window !== "undefined" && window.doNotTrack);
  return dnt === "1" || dnt === "yes" || dnt === true;
}

export function initPostHog() {
  if (initialized) return;
  const key = import.meta.env.VITE_POSTHOG_KEY;
  const host = import.meta.env.VITE_POSTHOG_HOST || "https://us.i.posthog.com";

  // Guard: no key → analytics disabled (no network, no errors).
  if (!key) return;

  // Respect Do-Not-Track: do not initialize tracking at all.
  if (doNotTrackEnabled()) return;

  posthog.init(key, {
    api_host: host,
    person_profiles: "identified_only",
    capture_pageview: true,
    autocapture: true,
    // Session replay with aggressive PII protection.
    disable_session_recording: false,
    session_recording: {
      // Mask every input value by default; only allowlisted fields are captured.
      maskAllInputs: true,
      // Any element with this class has its text masked in replays.
      maskTextSelector: ".ph-no-capture",
    },
    // Honor browser/extension opt-out signals.
    respect_dnt: true,
  });

  initialized = true;
}

export { posthog };
