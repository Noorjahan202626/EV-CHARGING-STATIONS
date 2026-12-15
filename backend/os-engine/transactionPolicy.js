const DEFAULT_LOCK_TIMEOUT_MS = 3_000;

export function getLockTimeoutMs() {
  const configured = Number(process.env.OS_ENGINE_LOCK_TIMEOUT_MS);
  return Number.isInteger(configured) && configured >= 100 && configured <= 30_000
    ? configured
    : DEFAULT_LOCK_TIMEOUT_MS;
}

export async function setPostgresLockTimeout(client, timeoutMs = getLockTimeoutMs()) {
  await client.query("SELECT set_config('lock_timeout', $1, true)", [`${timeoutMs}ms`]);
}

/** Translate retryable OS/PostgreSQL contention into stable HTTP responses. */
export function respondToConcurrencyError(res, error, operation = "Resource") {
  if (["OS_LOCK_TIMEOUT", "55P03"].includes(error?.code)) {
    return res.status(409).json({
      ok: false,
      code: "LOCK_TIMEOUT",
      lockStatus: "TIMEOUT",
      error: `${operation} is busy. Please try again.`,
    });
  }
  if (error?.code === "23P01") {
    return res.status(409).json({
      ok: false,
      code: "RESERVATION_CONFLICT",
      lockStatus: "REJECTED",
      error: "This resource or time slot was allocated by another request. Please choose another slot.",
    });
  }
  if (error?.code === "40P01") {
    res.set("Retry-After", "1");
    return res.status(503).json({
      ok: false,
      code: "RETRYABLE_DEADLOCK",
      lockStatus: "RETRY",
      error: `${operation} conflicted with another transaction. Please retry shortly.`,
    });
  }
  return null;
}
