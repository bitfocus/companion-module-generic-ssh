import type ssh from 'ssh2'
import { CMD_ERROR_FEEDBACK_NAME, CMD_ERROR_VAR_NAME } from './constants.js'
import type { SSHInstance } from './main.js'

/** Limit how much of STDERR gets put into an error message */
const MAX_STDERR_LENGTH = 500

function formatStderr(stderr: string): string {
	const trimmed = stderr.trim()
	if (trimmed.length <= MAX_STDERR_LENGTH) return trimmed
	return trimmed.slice(0, MAX_STDERR_LENGTH) + '…'
}

/**
 * Run a single command, resolving once it has finished.
 * Rejects if the command could not be run, exited with a non 0 code, or wrote anything to STDERR.
 */
async function runExecCommand(self: SSHInstance, sshClient: ssh.Client, cmd: string): Promise<void> {
	return new Promise((resolve, reject) => {
		self.log('debug', 'Executing command: ' + cmd)

		sshClient.exec(cmd, (err, stream) => {
			if (err) {
				reject(new Error(`Command "${cmd}" failed to start: ${err.message}`))
				return
			}

			let exitCode: number | null | undefined
			let stderr = ''
			let streamError: Error | undefined

			stream.stderr.on('data', (data: Buffer) => {
				stderr += data.toString()
			})

			stream.on('data', (data: Buffer) => {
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
					reject(new Error(`Command "${cmd}" failed: ${streamError.message}`))
				} else if (exitCode !== 0) {
					const details = stderr ? `: ${formatStderr(stderr)}` : ''
					reject(new Error(`Command "${cmd}" exited with code ${exitCode}${details}`))
				} else if (stderr) {
					reject(new Error(`Command "${cmd}" wrote to STDERR: ${formatStderr(stderr)}`))
				} else {
					resolve()
				}
			})
		})
	})
}

/**
 * Run the commands in an interactive shell session, resolving once the session has closed.
 * Rejects if the session could not be opened, or the shell exited with a non 0 code.
 */
async function runShellCommands(self: SSHInstance, sshClient: ssh.Client, cmds: string): Promise<void> {
	return new Promise((resolve, reject) => {
		sshClient.shell((err, stream) => {
			if (err) {
				reject(new Error(`Failed to open shell session: ${err.message}`))
				return
			}

			let streamError: Error | undefined

			stream
				.on('close', (code?: number | null) => {
					self.log('debug', 'Shell session closed with code: ' + code)
					if (streamError) {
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
			name: 'Execute SSH Command',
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
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					const cmds = String(event.options.cmd ?? '')
						.split(/\r?\n/)
						.filter((cmd) => cmd.trim() !== '')

					const results = await Promise.allSettled(cmds.map(async (cmd) => runExecCommand(self, sshClient, cmd)))

					const failures = results.flatMap((result) =>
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
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				try {
					const sshClient = getReadyClient()

					// Companion resolves useVariables options before invoking the callback.
					await runShellCommands(self, sshClient, String(event.options.cmd ?? ''))
				} catch (e) {
					setCommandError(true)
					throw e
				}
			},
		},
	})
}
