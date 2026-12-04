const positive = (value, fallback) => {
  const n = parseInt(value || '', 10)
  return n > 0 ? n : fallback
}

/** The access hook's settings from the environment (see index.mjs). */
export function readSettings(env = process.env) {
  return {
    url: env.ACCESS_HOOK_URL,
    token: env.ACCESS_HOOK_TOKEN,
    recheckSeconds: positive(env.ACCESS_HOOK_RECHECK_SECONDS, 3600),
    denySeconds: positive(env.ACCESS_HOOK_DENY_SECONDS, 60),
    timeoutMs: positive(env.ACCESS_HOOK_TIMEOUT_MS, 3000),
  }
}
