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

/**
 * How often to retry when the config can't be used, such as a private key which can't be read or parsed.
 * The problem may be fixed without the config changing, eg the key file becoming available
 */
export const CONFIG_RETRY_DELAY_MS = 30_000

/** How long to wait for a command channel to be opened, before giving up */
export const COMMAND_START_TIMEOUT_MS = 10_000
