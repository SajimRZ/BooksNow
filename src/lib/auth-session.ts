export const DEFAULT_SESSION_TIMEOUT_SECONDS = 60 * 60 * 24 * 30;

export function getSessionTimeoutSeconds(): number {
  const raw = process.env.DEBUG_SESSION_TIMEOUT_SECONDS?.trim();
  if (!raw) return DEFAULT_SESSION_TIMEOUT_SECONDS;

  const seconds = Number(raw);
  if (!Number.isInteger(seconds) || seconds <= 0) {
    return DEFAULT_SESSION_TIMEOUT_SECONDS;
  }

  return seconds;
}

export function isSessionExpired(
  issuedAt: unknown,
  timeoutSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return typeof issuedAt === "number" && nowSeconds - issuedAt >= timeoutSeconds;
}
