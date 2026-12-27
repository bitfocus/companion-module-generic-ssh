import type ssh from 'ssh2'
import { CMD_ERROR_FEEDBACK_NAME, CMD_ERROR_VAR_NAME, COMMAND_START_TIMEOUT_MS } from './constants.js'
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
			wait: boolean
			resultType: ResultType
			loginShell: boolean
		}
		/** null when the action doesn't wait for the command to finish */
		result: string | CommandResult | null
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
 * Open a channel, giving up if the server doesn't respond in time.
 * Without this, a connection which has silently dropped would leave the channel waiting until the socket times out.
 * `setup` is called as soon as the channel is open, before anything else can run, so that no events from it are missed.
 */
async function openChannel<T>(
	description: string,
	open: (callback: (err: Error | undefined, stream: ssh.ClientChannel) => void) => void,
	setup: (stream: ssh.ClientChannel) => T,
): Promise<T> {
	return new Promise((resolve, reject) => {
		let settled = false

		const timeout = setTimeout(() => {
			settled = true
			reject(new Error(`${description} did not start within ${COMMAND_START_TIMEOUT_MS / 1000}s`))
		}, COMMAND_START_TIMEOUT_MS)

		open((err, stream) => {
			clearTimeout(timeout)
			if (settled) {
				// it has already been given up on
				if (!err) stream.close()
				return
			}
			settled = true

			if (err) {
				reject(new Error(`${description} failed to start: ${err.message}`))
			} else {
				resolve(setup(stream))
			}
		})
	})
}

/** A command which has been started */
type StartedCommand = {
	stream: ssh.ClientChannel
	/** Resolves with the result once the command has finished. Rejects if the channel fails */
	done: Promise<CommandResult>
}

/**
 * Start a command, resolving once it is running.
 * Rejects if the command could not be started.
 */
async function startExecCommand(self: SSHInstance, sshClient: ssh.Client, cmd: string): Promise<StartedCommand> {
	self.log('debug', 'Executing command: ' + cmd)

	return openChannel(
		`Command "${cmd}"`,
		(callback) => sshClient.exec(cmd, callback),
		(stream) => {
			// attach the listeners straight away, so that no output is missed
			const done = new Promise<CommandResult>((resolveDone, rejectDone) => {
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
					exitCode ??= code

					if (streamError) {
						rejectDone(new Error(`Command "${cmd}" failed: ${streamError.message}`))
					} else {
						resolveDone({
							stdout: stdout.toString(),
							stderr: stderr.toString(),
							exitCode: exitCode ?? null,
						})
					}
				})
			})

			// Nothing is sent to the command's input, so close it. Otherwise a command which reads its input would wait forever
			stream.end()

			return { stream, done }
		},
	)
}

/**
 * Run a command and wait for its result.
 * Only rejects if the command could not be run, or was aborted. A non 0 exit code or STDERR output is part of the result.
 */
async function captureExecCommand(
	self: SSHInstance,
	sshClient: ssh.Client,
	cmd: string,
	signal: AbortSignal,
): Promise<CommandResult> {
	signal.throwIfAborted()

	const { stream, done } = await startExecCommand(self, sshClient, cmd)

	// Close the channel if the action is aborted, so that the command doesn't keep running in the background
	const onAbort = () => stream.close()
	if (signal.aborted) onAbort()
	signal.addEventListener('abort', onAbort, { once: true })

	try {
		const result = await done
		signal.throwIfAborted()
		return result
	} finally {
		signal.removeEventListener('abort', onAbort)
	}
}

/**
 * Check the result of a command run by the legacy action, which treats any STDERR output as a failure
 * @returns a description of the failure, or undefined if it succeeded
 */
function describeLegacyFailure(cmd: string, result: CommandResult): string | undefined {
	if (result.exitCode !== 0) {
		const details = result.stderr ? `: ${formatStderr(result.stderr)}` : ''
		return `Command "${cmd}" exited with code ${result.exitCode}${details}`
	} else if (result.stderr) {
		return `Command "${cmd}" wrote to STDERR: ${formatStderr(result.stderr)}`
	}
	return undefined
}

/**
 * Start the commands in an interactive shell session, resolving once they have been sent.
 * Rejects if the session could not be opened. Any failure after that is reported with `onFailure`
 */
async function startShellCommands(
	self: SSHInstance,
	sshClient: ssh.Client,
	cmds: string,
	onFailure: (message: string) => void,
): Promise<void> {
	return openChannel(
		'Shell session',
		(callback) => sshClient.shell(callback),
		(stream) => {
			let streamError: Error | undefined

			stream
				.on('close', (code?: number | null) => {
					self.log('debug', 'Shell session closed with code: ' + code)
					if (streamError) {
						onFailure(`Shell session failed: ${streamError.message}`)
					} else if (code !== 0) {
						onFailure(`Shell session exited with code ${code}`)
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
		},
	)
}

export function updateActionDefinitions(self: SSHInstance): void {
	const setCommandError = (isError: boolean) => {
		self.setVariableValues({ [CMD_ERROR_VAR_NAME]: isError })
		self.checkFeedbacks(CMD_ERROR_FEEDBACK_NAME)
	}

	/** Report a failure from a command which is no longer being waited for */
	const reportBackgroundFailure = (message: string) => {
		self.log('error', message)
		setCommandError(true)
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
				'Kept for existing buttons. Use "Execute SSH Command" instead, which runs multiple lines in order as a single script.',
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
			// The action completes once the commands have started, the commands are not waited for.
			// Any failures after that are reported through the log, variable and feedback
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					const cmds = String(event.options.cmd ?? '')
						.split(/\r?\n/)
						.filter((cmd) => cmd.trim() !== '')

					const started = await Promise.allSettled(
						cmds.map(async (cmd) => {
							const command = await startExecCommand(self, sshClient, cmd)
							command.done.then(
								(result) => {
									const failure = describeLegacyFailure(cmd, result)
									if (failure) reportBackgroundFailure(failure)
								},
								(e: Error) => reportBackgroundFailure(e.message),
							)
						}),
					)

					const failures = started.flatMap((result) =>
						result.status === 'rejected'
							? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
							: [],
					)
					if (failures.length) throw new Error(failures.join('\n'))
				} catch (e) {
					setCommandError(true)
					throw e
				}
			},
		},
		execCommandWithResult: {
			name: 'Execute SSH Command',
			description: 'Runs a command. When waiting for it to finish, its output is provided as the result of the action',
			options: [
				{
					id: 'cmd',
					type: 'textinput',
					label: 'Command',
					description: 'Multiple lines are run in order as a single script.',
					useVariables: true,
					multiline: true,
				},
				{
					id: 'wait',
					type: 'checkbox',
					label: 'Wait for the command to finish',
					default: true,
					description:
						'Wait for the command to finish, to provide its output as the result. Disable this for commands which take a long time and nothing needs to wait for, as Companion may stop long running actions.',
					// used by isVisibleExpression
					disableAutoExpression: true,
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
					isVisibleExpression: '$(options:wait)',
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
					if (!cmd.trim()) throw new Error('No command to execute')
					if (event.options.loginShell) cmd = wrapInLoginShell(cmd)

					if (event.options.wait === false) {
						// The action completes once the command has started. Any failures after that are reported through the log, variable and feedback
						const command = await startExecCommand(self, sshClient, cmd)
						command.done.then(
							(result) => {
								if (result.exitCode !== 0) {
									const details = result.stderr ? `: ${formatStderr(result.stderr)}` : ''
									reportBackgroundFailure(`Command exited with code ${result.exitCode}${details}`)
								} else if (result.stderr) {
									setCommandError(true)
								}
							},
							(e: Error) => reportBackgroundFailure(e.message),
						)
						return null
					}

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
			// The action completes once the commands have been sent, the shell session is not waited for.
			// Any failures after that are reported through the log, variable and feedback
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					await startShellCommands(self, sshClient, String(event.options.cmd ?? ''), reportBackgroundFailure)
				} catch (e) {
					setCommandError(true)
					throw e
				}
			},
		},
	})
}
