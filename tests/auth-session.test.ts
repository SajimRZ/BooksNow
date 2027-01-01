import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SESSION_TIMEOUT_SECONDS,
  getSessionTimeoutSeconds,
  isSessionExpired,
} from "@/lib/auth-session";

describe("JWT session timeout", () => {
  const originalTimeout = process.env.DEBUG_SESSION_TIMEOUT_SECONDS;

  afterEach(() => {
    if (originalTimeout === undefined) {
      delete process.env.DEBUG_SESSION_TIMEOUT_SECONDS;
    } else {
      process.env.DEBUG_SESSION_TIMEOUT_SECONDS = originalTimeout;
    }
  });

  it("uses a 24-hour default", () => {
    delete process.env.DEBUG_SESSION_TIMEOUT_SECONDS;
    expect(DEFAULT_SESSION_TIMEOUT_SECONDS).toBe(86_400);
    expect(getSessionTimeoutSeconds()).toBe(DEFAULT_SESSION_TIMEOUT_SECONDS);
  });

  it("uses a valid debug timeout", () => {
    process.env.DEBUG_SESSION_TIMEOUT_SECONDS = "60";
    expect(getSessionTimeoutSeconds()).toBe(60);
  });

  it("rejects invalid debug timeout values", () => {
    for (const value of ["0", "-1", "abc", "1.5"]) {
      process.env.DEBUG_SESSION_TIMEOUT_SECONDS = value;
      expect(getSessionTimeoutSeconds()).toBe(DEFAULT_SESSION_TIMEOUT_SECONDS);
    }
  });

  it("expires a session at the configured timeout", () => {
    expect(isSessionExpired(1000, 60, 1059)).toBe(false);
    expect(isSessionExpired(1000, 60, 1060)).toBe(true);
  });
});
