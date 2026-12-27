import type ssh from 'ssh2'
import { CMD_ERROR_FEEDBACK_NAME, CMD_ERROR_VAR_NAME } from './constants.js'
import type SSHInstance from './main.js'

export type ActionsSchema = {
	execCommand: {
		options: {
			cmd: string
		}
	}
	shellCommand: {
		options: {
			cmd: string
		}
	}
	execCommandWithResult: {
		options: {
			cmd: string
			resultType: ResultType
			loginShell: boolean
		}
		result: string | CommandResult
	}
}

type ResultType = 'stdout' | 'full'

/** The full result of running a command */
type CommandResult = {
	stdout: string
	stderr: string
	exitCode: number | null
}

/** Limit how much output gets captured from a command, so that a runaway command can't fill memory or variables */
const MAX_OUTPUT_BYTES = 64 * 1024

/** Limit how much of STDERR gets put into an error message */
const MAX_STDERR_LENGTH = 500

function formatStderr(stderr: string): string {
	const trimmed = stderr.trim()
	if (trimmed.length <= MAX_STDERR_LENGTH) return trimmed
	return trimmed.slice(0, MAX_STDERR_LENGTH) + '…'
}

/**
 * Close the channel if the action is aborted, so that the command doesn't keep running in the background.
 * Returns a function to remove the listener once the channel has closed.
 */
function closeChannelOnAbort(stream: ssh.ClientChannel, signal: AbortSignal): () => void {
	const onAbort = () => stream.close()
	signal.addEventListener('abort', onAbort, { once: true })
	return () => signal.removeEventListener('abort', onAbort)
}

/** Collects the output of a stream, up to MAX_OUTPUT_BYTES */
class OutputCollector {
	readonly #chunks: Buffer[] = []
	#length = 0
	#truncated = false

	push(data: Buffer): void {
		const remaining = MAX_OUTPUT_BYTES - this.#length
		if (data.length > remaining) this.#truncated = true
		if (remaining <= 0) return

		const chunk = data.length > remaining ? data.subarray(0, remaining) : data
		this.#chunks.push(chunk)
		this.#length += chunk.length
	}

	toString(): string {
		// decode once at the end, so that multi-byte characters split across chunks are not corrupted
		const text = Buffer.concat(this.#chunks).toString('utf8')
		return this.#truncated ? text + '\n[output truncated]' : text
	}
}

/** Remove a single trailing line break, so that `hostname` gives `myhost` rather than `myhost\n` */
function trimTrailingNewline(text: string): string {
	return text.replace(/\r?\n$/, '')
}

/**
 * Wrap a command to run it in a login shell, so that the user's profile (eg PATH changes) is loaded like in an interactive session
 */
function wrapInLoginShell(cmd: string): string {
	return `exec "$SHELL" -l -c '${cmd.replaceAll("'", "'\\''")}'`
}

/**
 * Run a command and capture its output.
 * Only rejects if the command could not be run, or was aborted. A non 0 exit code or STDERR output is part of the result.
 */
async function captureExecCommand(
	self: SSHInstance,
	sshClient: ssh.Client,
	cmd: string,
	signal: AbortSignal,
): Promise<CommandResult> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted()

		self.log('debug', 'Executing command: ' + cmd)

		sshClient.exec(cmd, (err, stream) => {
			if (err) {
				reject(new Error(`Command "${cmd}" failed to start: ${err.message}`))
				return
			}

			const removeAbortListener = closeChannelOnAbort(stream, signal)

			const stdout = new OutputCollector()
			const stderr = new OutputCollector()
			let exitCode: number | null | undefined
			let streamError: Error | undefined

			stream.stderr.on('data', (data: Buffer) => {
				stderr.push(data)
			})

			stream.on('data', (data: Buffer) => {
				stdout.push(data)
				self.log('debug', data.toString())
			})

			stream.on('exit', (code: number | null) => {
				exitCode = code
			})

			stream.on('error', (e: Error) => {
				streamError = e
			})

			stream.on('close', (code?: number | null) => {
				removeAbortListener()
				exitCode ??= code

				if (signal.aborted) {
					reject(new Error('Aborted'))
				} else if (streamError) {
					reject(new Error(`Command "${cmd}" failed: ${streamError.message}`))
				} else {
					resolve({
						stdout: stdout.toString(),
						stderr: stderr.toString(),
						exitCode: exitCode ?? null,
					})
				}
			})
		})
	})
}

/**
 * Run a single command, resolving once it has finished.
 * Rejects if the command could not be run, exited with a non 0 code, or wrote anything to STDERR.
 */
async function runExecCommand(
	self: SSHInstance,
	sshClient: ssh.Client,
	cmd: string,
	signal: AbortSignal,
): Promise<void> {
	const result = await captureExecCommand(self, sshClient, cmd, signal)

	if (result.exitCode !== 0) {
		const details = result.stderr ? `: ${formatStderr(result.stderr)}` : ''
		throw new Error(`Command "${cmd}" exited with code ${result.exitCode}${details}`)
	} else if (result.stderr) {
		throw new Error(`Command "${cmd}" wrote to STDERR: ${formatStderr(result.stderr)}`)
	}
}

/**
 * Run the commands in an interactive shell session, resolving once the session has closed.
 * Rejects if the session could not be opened, or the shell exited with a non 0 code.
 */
async function runShellCommands(
	self: SSHInstance,
	sshClient: ssh.Client,
	cmds: string,
	signal: AbortSignal,
): Promise<void> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted()

		sshClient.shell((err, stream) => {
			if (err) {
				reject(new Error(`Failed to open shell session: ${err.message}`))
				return
			}

			const removeAbortListener = closeChannelOnAbort(stream, signal)

			let streamError: Error | undefined

			stream
				.on('close', (code?: number | null) => {
					removeAbortListener()
					self.log('debug', 'Shell session closed with code: ' + code)
					if (signal.aborted) {
						reject(new Error('Aborted'))
					} else if (streamError) {
						reject(new Error(`Shell session failed: ${streamError.message}`))
					} else if (code !== 0) {
						reject(new Error(`Shell session exited with code ${code}`))
					} else {
						resolve()
					}
				})
				.on('data', (data: Buffer) => {
					self.log('debug', data.toString())
				})
				.on('error', (e: Error) => {
					streamError = e
					sshClient.end()
				})

			// make sure to send an exit at the end, so that the shell session ends when the commands are done
			const input = cmds + '\nexit\n'

			self.log('debug', 'Executing commands: ' + input)
			stream.end(input)
		})
	})
}

export function updateActionDefinitions(self: SSHInstance): void {
	const setCommandError = (isError: boolean) => {
		self.setVariableValues({ [CMD_ERROR_VAR_NAME]: isError })
		self.checkFeedbacks(CMD_ERROR_FEEDBACK_NAME)
	}

	const getReadyClient = (): ssh.Client => {
		const sshClient = self.sshClient
		if (!sshClient || !self.sshReady) throw new Error('SSH connection is not ready')
		return sshClient
	}

	self.setActionDefinitions({
		execCommand: {
			name: 'Execute SSH Command (Legacy)',
			description:
				'Kept for existing buttons. Use "Execute SSH Command and get result" instead, which runs multiple lines in order as a single script.',
			// list this after the other actions
			sortName: 'zzz Execute SSH Command (Legacy)',
			options: [
				{
					id: 'cmd',
					type: 'textinput',
					label: 'Command',
					description:
						'Each line is run as a separate command. All of the commands are started at the same time, without waiting for each other.',
					useVariables: true,
					multiline: true,
				},
			],
			callback: async (event, context) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					const cmds = String(event.options.cmd ?? '')
						.split(/\r?\n/)
						.filter((cmd) => cmd.trim() !== '')

					const results = await Promise.allSettled(
						cmds.map(async (cmd) => runExecCommand(self, sshClient, cmd, context.signal)),
					)
					context.signal.throwIfAborted()

					const failures = results.flatMap((result) =>
						result.status === 'rejected'
							? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
							: [],
					)
					if (failures.length) throw new Error(failures.join('\n'))
				} catch (e) {
					// an aborted action is not a command error, and companion ignores the thrown error
					if (!context.signal.aborted) setCommandError(true)
					throw e
				}
			},
		},
		execCommandWithResult: {
			name: 'Execute SSH Command and get result',
			description: 'Runs a command, and provides its output as the result of the action',
			options: [
				{
					id: 'cmd',
					type: 'textinput',
					label: 'Command',
					description: 'Multiple lines are run in order as a single script, and their combined output is returned.',
					useVariables: true,
					multiline: true,
				},
				{
					id: 'resultType',
					type: 'dropdown',
					label: 'Result',
					default: 'stdout',
					choices: [
						{ id: 'stdout', label: 'Output' },
						{ id: 'full', label: 'Full result' },
					],
					description:
						'Output: the text the command printed, the action fails if the command exits with a non 0 code.\n' +
						'Full result: an object of `stdout`, `stderr` and `exitCode`, the action only fails if the command could not be run.',
				},
				{
					id: 'loginShell',
					type: 'checkbox',
					label: 'Run as login shell',
					default: false,
					description:
						"Load the user's profile before running the command, like an interactive session does. Use this if commands or PATH changes from your profile are missing.",
				},
			],
			hasResult: true,
			callback: async (event, context) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					let cmd = String(event.options.cmd ?? '')
					if (event.options.loginShell) cmd = wrapInLoginShell(cmd)

					const result = await captureExecCommand(self, sshClient, cmd, context.signal)
					result.stdout = trimTrailingNewline(result.stdout)
					result.stderr = trimTrailingNewline(result.stderr)

					if (result.exitCode !== 0 || result.stderr) setCommandError(true)

					if (event.options.resultType === 'full') return result

					if (result.exitCode !== 0) {
						const details = result.stderr ? `: ${formatStderr(result.stderr)}` : ''
						throw new Error(`Command exited with code ${result.exitCode}${details}`)
					}

					return result.stdout
				} catch (e) {
					// an aborted action is not a command error, and companion ignores the thrown error
					if (!context.signal.aborted) setCommandError(true)
					throw e
				}
			},
		},
		shellCommand: {
			name: 'Execute SSH Command in Shell Session (Advanced)',
			options: [
				{
					id: 'cmd',
					type: 'textinput',
					label: 'Command',
					description:
						'Runs in an interactive shell session. Each line is run in order, after the previous one has finished.',
					useVariables: true,
					multiline: true,
				},
			],
			callback: async (event, context) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					await runShellCommands(self, sshClient, String(event.options.cmd ?? ''), context.signal)
				} catch (e) {
					// an aborted action is not a command error, and companion ignores the thrown error
					if (!context.signal.aborted) setCommandError(true)
					throw e
				}
			},
		},
	})
}
