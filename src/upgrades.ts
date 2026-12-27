import type { CompanionStaticUpgradeScript } from '@companion-module/base'
import {
	DEFAULT_HANDSHAKE_TIMEOUT,
	DEFAULT_KEEPALIVE_INTERVAL,
	DEFAULT_PORT,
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
		},
		updatedActions: [],
		updatedFeedbacks: [],
	}
}

export const UpgradeScripts: CompanionStaticUpgradeScript<SSHConfig, SSHSecrets>[] = [
	convertNumericConfigFields,
	moveCredentialsToSecrets,
]
