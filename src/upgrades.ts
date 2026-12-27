import type { CompanionMigrationAction, CompanionStaticUpgradeScript } from '@companion-module/base'
import {
	DEFAULT_HANDSHAKE_TIMEOUT,
	DEFAULT_KEEPALIVE_INTERVAL,
	DEFAULT_PORT,
	type AuthMode,
	type SSHConfig,
	type SSHSecrets,
} from './config.js'

function toNumber(value: unknown, fallback: number): number {
	if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value.trim())
		if (Number.isFinite(parsed)) return parsed
	}
	return fallback
}

/**
 * The port, keepaliveInterval and handshakeCompleteTimeout fields used to be textinputs, so they may be stored as strings.
 * Convert them to numbers now that they are number fields.
 */
const convertNumericConfigFields: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets> = (_context, props) => {
	if (!props.config) {
		return { updatedConfig: null, updatedActions: [], updatedFeedbacks: [] }
	}

	const oldConfig = props.config as Partial<Record<keyof SSHConfig, unknown>>

	return {
		updatedConfig: {
			...props.config,
			port: toNumber(oldConfig.port, DEFAULT_PORT),
			keepaliveInterval: toNumber(oldConfig.keepaliveInterval, DEFAULT_KEEPALIVE_INTERVAL),
			handshakeCompleteTimeout: toNumber(oldConfig.handshakeCompleteTimeout, DEFAULT_HANDSHAKE_TIMEOUT),
		},
		updatedActions: [],
		updatedFeedbacks: [],
	}
}

/**
 * The password and passphrase used to be stored in the config, move them into the secrets store.
 * Also drops any stray privateKey value.
 */
const moveCredentialsToSecrets: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets> = (_context, props) => {
	if (!props.config) {
		return { updatedConfig: null, updatedActions: [], updatedFeedbacks: [] }
	}

	const {
		password,
		passphrase,
		// privateKey was never a config field, but make sure that a key can never be left sitting in the config
		privateKey: _privateKey,
		...newConfig
	} = props.config as SSHConfig & Partial<Record<keyof SSHSecrets | 'privateKey', unknown>>

	return {
		updatedConfig: newConfig,
		updatedSecrets: {
			...props.secrets,
			password: typeof password === 'string' ? password : (props.secrets?.password ?? ''),
			passphrase: typeof passphrase === 'string' ? passphrase : (props.secrets?.passphrase ?? ''),
			privateKey: props.secrets?.privateKey ?? '',
		},
		updatedActions: [],
		updatedFeedbacks: [],
	}
}

/**
 * The command inputs used to be single line, with `\n` to separate commands and `\\n` to represent a literal `\n`.
 * They are now multiline, so convert the escapes into real line breaks.
 */
const convertCommandsToMultiline: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets> = (_context, props) => {
	const updatedActions: CompanionMigrationAction[] = []

	for (const action of props.actions) {
		if (action.actionId !== 'execCommand' && action.actionId !== 'shellCommand') continue

		// only plain values need converting, expressions were not possible with the old single line input
		const cmd = action.options.cmd
		if (!cmd || cmd.isExpression || typeof cmd.value !== 'string') continue

		const newCmd = cmd.value
			// `\n` not preceeded by a backslash is a line break
			.replace(/(?<!\\)\\n/g, '\n')
			// `\\n` is a literal `\n`
			.replace(/\\\\n/g, '\\n')

		if (newCmd !== cmd.value) {
			action.options.cmd = { isExpression: false, value: newCmd }
			updatedActions.push(action)
		}
	}

	return { updatedConfig: null, updatedActions, updatedFeedbacks: [] }
}

/**
 * The authentication method used to be chosen based on which fields were filled in. It is now an explicit choice.
 */
const addAuthMode: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets> = (_context, props) => {
	if (!props.config) {
		return { updatedConfig: null, updatedActions: [], updatedFeedbacks: [] }
	}

	// a password was always preferred over a key file
	let authMode: AuthMode = 'password'
	if (!props.secrets?.password && props.config.privatekeypath) authMode = 'keyfile'

	return {
		updatedConfig: { ...props.config, authMode },
		updatedActions: [],
		updatedFeedbacks: [],
	}
}

export const UpgradeScripts: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets>[] = [
	convertNumericConfigFields,
	moveCredentialsToSecrets,
	convertCommandsToMultiline,
	addAuthMode,
]
