import { afterEach, describe, expect, it, vi } from "vitest";
import { signSession, verifySession } from "../lib/session";

const CURRENT_SECRET = "current-test-secret-that-is-long-enough";
const PREVIOUS_SECRET = "previous-test-secret-that-is-long-enough";
const UNKNOWN_SECRET = "unknown-test-secret-that-is-long-enough";

function signWithSecret(userId: string, secret: string): string {
  const original = process.env.SESSION_SECRET;

  process.env.SESSION_SECRET = secret;

  try {
    return signSession(userId);
  } finally {
    process.env.SESSION_SECRET = original;
  }
}

describe("session secret rotation", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.SESSION_SECRET_PREVIOUS;
  });

  it("verifies a session signed with the current secret", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    delete process.env.SESSION_SECRET_PREVIOUS;

    const token = signSession("user-1");

    expect(verifySession(token)?.userId).toBe("user-1");
  });

  it("verifies a session signed with the previous secret during rotation", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    process.env.SESSION_SECRET_PREVIOUS = PREVIOUS_SECRET;

    const previousToken = signWithSecret("user-1", PREVIOUS_SECRET);

    expect(verifySession(previousToken)?.userId).toBe("user-1");
  });

  it("signs new sessions with the current secret", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    process.env.SESSION_SECRET_PREVIOUS = PREVIOUS_SECRET;

    const token = signSession("user-1");
    const previousToken = signWithSecret("user-1", PREVIOUS_SECRET);

    expect(verifySession(token)?.userId).toBe("user-1");
    expect(verifySession(previousToken)?.userId).toBe("user-1");
    expect(token).not.toBe(previousToken);
  });

  it("rejects a session signed with an unknown secret", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    process.env.SESSION_SECRET_PREVIOUS = PREVIOUS_SECRET;

    const unknownToken = signWithSecret("user-1", UNKNOWN_SECRET);

    expect(verifySession(unknownToken)).toBeNull();
  });

  it("rejects a previous-secret session after rotation is complete", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    delete process.env.SESSION_SECRET_PREVIOUS;

    const previousToken = signWithSecret("user-1", PREVIOUS_SECRET);

    expect(verifySession(previousToken)).toBeNull();
  });

  it("does not treat the previous secret as valid when it matches the current secret", () => {
    process.env.SESSION_SECRET = CURRENT_SECRET;
    process.env.SESSION_SECRET_PREVIOUS = CURRENT_SECRET;

    const token = signSession("user-1");

    expect(verifySession(token)?.userId).toBe("user-1");
  });
});