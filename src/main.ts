import {
	Ciphers,
	ConfigFields,
	DEFAULT_HANDSHAKE_TIMEOUT,
	DEFAULT_KEEPALIVE_INTERVAL,
	DEFAULT_PORT,
	type SSHConfig,
	type SSHSecrets,
} from './config.js'
import { InstanceBase, runEntrypoint, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { updateActionDefinitions } from './actions.js'
import { updateFeedbackDefinitions } from './feedbacks.js'
import { initVariables } from './variables.js'
import { createAlgorithmsObjectForSSH2 } from './algorithms.js'
import { UpgradeScripts } from './upgrades.js'
import * as Constants from './constants.js'
import ssh from 'ssh2'
import fs from 'fs'

function toNumberOr(value: unknown, fallback: number): number {
	const num = Number(value)
	return Number.isFinite(num) ? num : fallback
}

export class SSHInstance extends InstanceBase<SSHConfig, SSHSecrets> {
	config: SSHConfig | undefined
	secrets: SSHSecrets | undefined

	reconnectTimer?: NodeJS.Timeout

	sshClient?: ssh.Client
	sshReady = false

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

	queueReconnect(): void {
		this.clearReconnectTimer()

		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined
			this.initSSH()
		}, Constants.RECONNECT_INVERVAL_MS)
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
		const password = this.secrets?.password || undefined
		const passphrase = this.secrets?.passphrase || undefined
		if (!config?.host) {
			this.updateStatus(InstanceStatus.BadConfig, 'No host configured')
			return
		}

		// create the ssh connection
		const sshClient = new ssh.Client()
		this.sshClient = sshClient

		// ignore any events from a client that has since been replaced or destroyed
		const isCurrent = () => this.sshClient === sshClient

		let loadedPrivateKey: string | undefined
		// we will enable key-based authentication and load the key from the filepath if there is no password present
		if (!password) {
			if (config.privatekeypath) {
				try {
					// since we are configured to use key-based authentication, we will configure the client config to do so.
					loadedPrivateKey = fs.readFileSync(config.privatekeypath, 'utf8')
					this.log('debug', 'private-key file loaded successfully!')
				} catch (err) {
					this.log('error', 'private-key file load error: ' + err)
				}
			} else {
				this.log('warn', 'No password or private-key file configured')
			}
		}

		// setup the needed parameters for the SSH client connection
		const clientConfig: ssh.ConnectConfig = {
			host: config.host,
			port: toNumberOr(config.port, DEFAULT_PORT),
			username: config.username,
			password,
			privateKey: loadedPrivateKey,
			passphrase,
			keepaliveInterval: toNumberOr(config.keepaliveInterval, DEFAULT_KEEPALIVE_INTERVAL),
			tryKeyboard: true,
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
			this.updateStatus(InstanceStatus.ConnectionFailure)
			this.queueReconnect()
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
				`using ${password ? 'password' : loadedPrivateKey ? 'private-key' : 'no'} authentication ` +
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

runEntrypoint(SSHInstance, UpgradeScripts)
