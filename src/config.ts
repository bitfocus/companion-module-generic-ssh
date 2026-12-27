import { Regex, type SomeCompanionConfigField } from '@companion-module/base'

export enum Ciphers {
	AUTO = 0,
	AES256 = 1,
	AES192 = 2,
	AES128 = 3,
}

export type AuthMode = 'password' | 'privatekey' | 'keyfile'

export type SSHConfig = {
	host: string
	port: number
	username: string
	authMode: AuthMode
	privatekeypath: string
	keepaliveInterval: number
	handshakeCompleteTimeout: number
	preferedCipher: Ciphers
}

export type SSHSecrets = {
	password: string
	privateKey: string
	passphrase: string
}

export const DEFAULT_PORT = 22
/** Send keepalives by default, so that a connection which has silently dropped is noticed */
export const DEFAULT_KEEPALIVE_INTERVAL = 10_000
export const DEFAULT_HANDSHAKE_TIMEOUT = 20000

export const ConfigFields: SomeCompanionConfigField[] = [
	{
		type: 'textinput',
		id: 'host',
		label: 'Target Hostname/IP',
		width: 8,
		regex: Regex.HOSTNAME,
	},
	{
		type: 'number',
		id: 'port',
		label: 'Target Port',
		width: 4,
		min: 1,
		max: 65535,
		default: DEFAULT_PORT,
	},
	{
		type: 'textinput',
		id: 'username',
		label: 'Username',
		width: 6,
	},
	{
		type: 'dropdown',
		id: 'authMode',
		label: 'Authentication',
		width: 6,
		default: 'password',
		choices: [
			{ id: 'password', label: 'Password' },
			{ id: 'privatekey', label: 'Private Key' },
			{ id: 'keyfile', label: 'Private Key file' },
		],
	},
	{
		type: 'secret-text',
		id: 'password',
		label: 'Password',
		width: 6,
		isVisibleExpression: `$(options:authMode) == 'password'`,
	},
	{
		type: 'secret-text',
		id: 'privateKey',
		label: 'Private Key',
		width: 6,
		description: 'Paste the contents of the private key file, including the BEGIN and END lines',
		isVisibleExpression: `$(options:authMode) == 'privatekey'`,
	},
	{
		type: 'textinput',
		id: 'privatekeypath',
		label: 'Private Key file',
		width: 6,
		description: 'Full path to the private key file, on the machine running Companion',
		isVisibleExpression: `$(options:authMode) == 'keyfile'`,
	},
	{
		type: 'secret-text',
		id: 'passphrase',
		label: 'Private Key passphrase',
		width: 6,
		description: 'Only needed if the private key is encrypted',
		isVisibleExpression: `$(options:authMode) == 'privatekey' || $(options:authMode) == 'keyfile'`,
	},
	{
		type: 'number',
		id: 'keepaliveInterval',
		label: 'Keepalive Interval (ms)',
		width: 6,
		description: 'How often to send keepalive messages, to stop the connection being closed. 0 to disable',
		min: 0,
		max: 600_000,
		default: DEFAULT_KEEPALIVE_INTERVAL,
	},
	{
		type: 'number',
		id: 'handshakeCompleteTimeout',
		label: 'Connection timeout (ms)',
		width: 6,
		description:
			'How long to wait for the connection and login to complete before giving up. Increase this if the server is slow to ask for a password',
		min: 10,
		max: 600_000,
		default: DEFAULT_HANDSHAKE_TIMEOUT,
	},
	{
		type: 'dropdown',
		id: 'preferedCipher',
		label: 'Prefered Cipher Methods',
		width: 6,
		description: 'Prefer these ciphers when negotiating with the server. Auto uses the default order',
		default: Ciphers.AUTO,
		choices: [
			{
				id: Ciphers.AUTO,
				label: 'Auto',
			},
			{
				id: Ciphers.AES256,
				label: 'AES256',
			},
			{
				id: Ciphers.AES192,
				label: 'AES192',
			},
			{
				id: Ciphers.AES128,
				label: 'AES128',
			},
		],
	},
]
