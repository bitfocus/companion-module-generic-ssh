import {
	Ciphers,
	ConfigFields,
	DEFAULT_HANDSHAKE_TIMEOUT,
	DEFAULT_KEEPALIVE_INTERVAL,
	DEFAULT_PORT,
	type SSHConfig,
	type SSHSecrets,
} from './config.js'
import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { updateActionDefinitions, type ActionsSchema } from './actions.js'
import { updateFeedbackDefinitions, type FeedbacksSchema } from './feedbacks.js'
import { initVariables, type VariablesSchema } from './variables.js'
import { createAlgorithmsObjectForSSH2 } from './algorithms.js'
import { UpgradeScripts } from './upgrades.js'
import { normalisePrivateKey } from './privateKey.js'
import * as Constants from './constants.js'
import ssh from 'ssh2'
import fs from 'fs'

function toNumberOr(value: unknown, fallback: number): number {
	const num = Number(value)
	return Number.isFinite(num) ? num : fallback
}

export type ModuleSchema = {
	config: SSHConfig
	secrets: SSHSecrets
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

export default class SSHInstance extends InstanceBase<ModuleSchema> {
	config: SSHConfig | undefined
	secrets: SSHSecrets | undefined

	reconnectTimer?: NodeJS.Timeout

	sshClient?: ssh.Client
	sshReady = false
	/** How many reconnects have been attempted since the last successful connection */
	reconnectAttempts = 0
	/** Whether the queued reconnect is for an authentication failure */
	reconnectIsAuthFailure = false

	constructor(internal: unknown) {
		super(internal)
	}

	async init(config: SSHConfig, _isFirstInit: boolean, secrets: SSHSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets

		this.updateActions() // export actions
		this.updateFeedbacks() // export feedbacks
		this.updateVariableDefinitions() // export variable definitions
		this.initSSH() // start up SSH connection
	}

	clearReconnectTimer(): void {
		if (this.reconnectTimer !== undefined) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = undefined
		}
	}

	/**
	 * Queue a reconnect, with an exponential backoff between attempts.
	 * If a reconnect is already queued, this does nothing, so that multiple events for the same failure only count once.
	 */
	queueReconnect(isAuthFailure = false): void {
		if (this.reconnectTimer !== undefined) {
			// an auth failure needs the longer delay, even if a reconnect was already queued for the same failure
			if (!isAuthFailure || this.reconnectIsAuthFailure) return
			this.clearReconnectTimer()
			this.reconnectAttempts = Math.max(0, this.reconnectAttempts - 1)
		}
		this.reconnectIsAuthFailure = isAuthFailure

		const [minDelay, maxDelay] = isAuthFailure
			? [Constants.AUTH_RETRY_MIN_DELAY_MS, Constants.AUTH_RETRY_MAX_DELAY_MS]
			: [Constants.RECONNECT_MIN_DELAY_MS, Constants.RECONNECT_MAX_DELAY_MS]
		const delay = Math.min(minDelay * 2 ** Math.min(this.reconnectAttempts, 16), maxDelay)
		this.reconnectAttempts++

		this.log('info', `Reconnecting in ${Math.round(delay / 1000)}s`)

		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined
			this.initSSH()
		}, delay)
	}

	destroySSH(): void {
		this.sshReady = false

		if (this.sshClient !== undefined) {
			// clean up the SSH connection
			const client = this.sshClient
			delete this.sshClient
			client.removeAllListeners()
			// keep an error handler attached, so that any late errors from the old client don't crash the process
			client.on('error', () => {})
			client.destroy()
			this.updateStatus(InstanceStatus.Disconnected)
		}
	}

	initSSH(): void {
		this.clearReconnectTimer()
		this.destroySSH()

		const config = this.config
		if (!config?.host) {
			this.updateStatus(InstanceStatus.BadConfig, 'No host configured')
			return
		}

		// create the ssh connection
		const sshClient = new ssh.Client()
		this.sshClient = sshClient

		// ignore any events from a client that has since been replaced or destroyed
		const isCurrent = () => this.sshClient === sshClient

		const authMode = config.authMode ?? 'password'
		let password: string | undefined
		let privateKey: string | undefined
		switch (authMode) {
			case 'privatekey':
				privateKey = this.secrets?.privateKey ? normalisePrivateKey(this.secrets.privateKey) : undefined
				if (!privateKey) this.log('warn', 'No private key configured')
				break
			case 'keyfile':
				if (config.privatekeypath) {
					try {
						privateKey = fs.readFileSync(config.privatekeypath, 'utf8')
						this.log('debug', 'Private key file loaded')
					} catch (err) {
						this.log('error', 'Failed to load private key file: ' + err)
					}
				} else {
					this.log('warn', 'No private key file configured')
				}
				break
			case 'password':
			default:
				password = this.secrets?.password || undefined
				if (!password) this.log('warn', 'No password configured')
				break
		}
		const passphrase = (privateKey && this.secrets?.passphrase) || undefined

		// setup the needed parameters for the SSH client connection
		const clientConfig: ssh.ConnectConfig = {
			host: config.host,
			port: toNumberOr(config.port, DEFAULT_PORT),
			username: config.username,
			password,
			privateKey,
			passphrase,
			keepaliveInterval: toNumberOr(config.keepaliveInterval, DEFAULT_KEEPALIVE_INTERVAL),
			// some servers only accept a password through keyboard-interactive authentication
			tryKeyboard: authMode === 'password',
			algorithms: createAlgorithmsObjectForSSH2(config),
			readyTimeout: toNumberOr(config.handshakeCompleteTimeout, DEFAULT_HANDSHAKE_TIMEOUT),
			debug: (debugStr) => {
				this.log('debug', debugStr)
			}, // provides advanced debug info from ssh2 if debug logs are enabled.
		}

		// for password-based authentication, if the server requests for a password change,
		// we really can't do this interactively, so we will need to put the module into an error state and try again.
		sshClient.on('change password', (message) => {
			if (!isCurrent()) return
			this.log(
				'error',
				'Server requests that you change your password, please do this manually and try the module again in Companion: ' +
					message,
			)
			this.sshReady = false
			this.updateStatus(InstanceStatus.ConnectionFailure)
		})

		sshClient.on('error', (err) => {
			if (!isCurrent()) return
			this.log('error', 'Server connection error: ' + err)
			this.sshReady = false
			const isAuthFailure = err.level === 'client-authentication'
			if (isAuthFailure) {
				this.updateStatus(InstanceStatus.AuthenticationFailure, err.message)
			} else {
				this.updateStatus(InstanceStatus.ConnectionFailure, err.message)
			}
			this.queueReconnect(isAuthFailure)
		})

		sshClient.on('end', () => {
			if (!isCurrent()) return
			this.log('error', 'Server ended connection')
			this.sshReady = false
			this.updateStatus(InstanceStatus.Disconnected)
			this.queueReconnect()
		})

		sshClient.on('timeout', () => {
			if (!isCurrent()) return
			this.log('error', 'Server connection timed out')
			this.sshReady = false
			this.updateStatus(InstanceStatus.ConnectionFailure)
			this.queueReconnect()
		})

		sshClient.on('connect', () => {
			if (!isCurrent()) return
			// once we are connected, we will change the connection status to Connecting, as we still need to auth.
			this.log('debug', 'Server connection successful!')
			this.updateStatus(InstanceStatus.Connecting)
		})

		sshClient.on('ready', () => {
			if (!isCurrent()) return
			// once we recieve a ready event, we are authenticated and ready to go.
			this.log('debug', 'Server connection ready!')
			this.sshReady = true
			this.reconnectAttempts = 0
			this.updateStatus(InstanceStatus.Ok)
		})

		sshClient.on('greeting', (greeting) => {
			this.log('debug', 'Server greeting: ' + greeting)
		})

		sshClient.on('handshake', (negotiated) => {
			this.log('debug', 'Server handshake: ' + JSON.stringify(negotiated))
		})

		sshClient.on('keyboard-interactive', (_name, instructions, instructionsLang, prompts, finish) => {
			this.log('debug', 'Interactive triggered: ' + JSON.stringify(instructions))
			this.log('debug', 'Interactive triggered: ' + JSON.stringify(instructionsLang))
			this.log('debug', 'Interactive triggered: ' + JSON.stringify(prompts))
			if (prompts.length === 1 && /Password/i.test(prompts[0].prompt) && password) {
				finish([password])
			} else {
				// we can't answer these prompts, so respond with nothing to let the server move on rather than hanging
				finish([])
			}
		})

		// Only log known non-secret values, so that credentials can never end up in the logs
		this.log(
			'debug',
			`Connecting to ${clientConfig.username ?? ''}@${clientConfig.host}:${clientConfig.port} ` +
				`using ${authMode} authentication ` +
				`(keepalive: ${clientConfig.keepaliveInterval}ms, handshake timeout: ${clientConfig.readyTimeout}ms, ` +
				`cipher: ${Ciphers[config.preferedCipher] ?? config.preferedCipher})`,
		)

		this.updateStatus(InstanceStatus.Connecting)

		try {
			// initiate the SSH client connection
			sshClient.connect(clientConfig)
		} catch (err) {
			this.log('error', 'initiating connection failed, error: ' + err)
			this.updateStatus(InstanceStatus.ConnectionFailure)
			this.queueReconnect()
		}
	}

	// When module gets deleted
	async destroy(): Promise<void> {
		this.log('debug', 'destroy')

		// clear timers upon destroy to avoid leaked timers
		this.clearReconnectTimer()

		this.destroySSH()
	}

	async configUpdated(config: SSHConfig, secrets: SSHSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets
		this.reconnectAttempts = 0 // the config may have fixed the problem, so try again straight away
		this.initSSH() // restart SSH connection when the config is updated
	}

	// Return config fields for web config
	getConfigFields(): SomeCompanionConfigField[] {
		return ConfigFields
	}

	updateActions(): void {
		updateActionDefinitions(this)
	}

	updateFeedbacks(): void {
		updateFeedbackDefinitions(this)
	}

	updateVariableDefinitions(): void {
		initVariables(this)
	}
}
