/**
 * ==============================================================================
 * TIRWIN TALENT - ANTI-BOT & AUTOMATED SUBMISSION SECURITY MODULE
 * ==============================================================================
 * 
 * Provides defense-in-depth against automated bots and scripts:
 * 1. Invisible Honeypot Trap Detection
 * 2. Human Velocity & Time-To-Submit Verification (rejects < 2500ms submissions)
 * 3. Client Interaction Entropy Tracking (keystrokes, mouse moves, touch events)
 * 4. Dynamic Verification Token Generation
 * ==============================================================================
 */

export interface SecurityVerificationState {
  mountedAt: number;
  firstInteractionAt: number | null;
  interactionCount: number;
  honeypotValue: string;
}

export interface SecurityPayload {
  securityToken: string;
  elapsedMs: number;
  interactionCount: number;
  timestamp: number;
  honeypot: string;
}

const SECURITY_SALT = "TT_SECURE_HUMAN_2026";
const MIN_HUMAN_FILL_TIME_MS = 2500; // 2.5 seconds minimum for real humans

/**
 * Generates a verification signature using client entropy and timestamp
 */
export function generateSecurityToken(timestamp: number, elapsedMs: number, interactions: number): string {
  const seed = `${timestamp}_${elapsedMs}_${interactions}_${SECURITY_SALT}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    const char = seed.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0; // Convert to 32bit integer
  }
  return `TT_SEC_${Math.abs(hash).toString(36)}_${timestamp.toString(36)}`;
}

/**
 * Initializes anti-bot security listener on window/document
 */
export function initializeBotProtection(
  onInteraction: () => void
): () => void {
  let hasInteracted = false;

  const handleInteraction = () => {
    onInteraction();
    if (!hasInteracted) {
      hasInteracted = true;
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("mousemove", handleInteraction, { passive: true });
    window.addEventListener("keydown", handleInteraction, { passive: true });
    window.addEventListener("touchstart", handleInteraction, { passive: true });
    window.addEventListener("scroll", handleInteraction, { passive: true });
  }

  return () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("mousemove", handleInteraction);
      window.removeEventListener("keydown", handleInteraction);
      window.removeEventListener("touchstart", handleInteraction);
      window.removeEventListener("scroll", handleInteraction);
    }
  };
}

/**
 * Validates whether the submission exhibits human behavior or automated bot behavior
 */
export function validateHumanSubmission(
  state: SecurityVerificationState
): { isValid: boolean; error?: string; payload?: SecurityPayload } {
  // 1. Honeypot check: If bot filled the hidden input, reject immediately
  if (state.honeypotValue && state.honeypotValue.trim().length > 0) {
    return {
      isValid: false,
      error: "Automated submission detected. Please do not use autofill bots."
    };
  }

  // 2. Velocity check: Humans cannot realistically fill and submit forms in < 2.5 seconds
  const now = Date.now();
  const elapsedMs = now - state.mountedAt;
  if (elapsedMs < MIN_HUMAN_FILL_TIME_MS) {
    return {
      isValid: false,
      error: "Submission received too quickly. Please take a moment to verify your details."
    };
  }

  // 3. Stale session check (> 3 hours)
  if (elapsedMs > 3 * 60 * 60 * 1000) {
    return {
      isValid: false,
      error: "Session expired. Please refresh the page and try again."
    };
  }

  // 4. Human interaction check: Must have at least minimal interactions (touch/type/move)
  if (state.interactionCount < 1) {
    return {
      isValid: false,
      error: "Please interact with the form before submitting."
    };
  }

  // Generate payload for backend verification
  const securityToken = generateSecurityToken(now, elapsedMs, state.interactionCount);

  return {
    isValid: true,
    payload: {
      securityToken,
      elapsedMs,
      interactionCount: state.interactionCount,
      timestamp: now,
      honeypot: ""
    }
  };
}
