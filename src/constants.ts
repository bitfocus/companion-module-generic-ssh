export const CMD_ERROR_VAR_NAME = 'returnedError'
export const CMD_ERROR_FEEDBACK_NAME = 'commandErrorState'

/** Reconnect delays after a connection failure, doubling each attempt */
export const RECONNECT_MIN_DELAY_MS = 1000
export const RECONNECT_MAX_DELAY_MS = 60_000

/**
 * Reconnect delays after an authentication failure, doubling each attempt.
 * These are much longer, to avoid tools such as fail2ban banning us for repeated failed logins.
 */
export const AUTH_RETRY_MIN_DELAY_MS = 5 * 60_000
export const AUTH_RETRY_MAX_DELAY_MS = 30 * 60_000
