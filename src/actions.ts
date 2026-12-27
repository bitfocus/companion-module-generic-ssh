import { CMD_ERROR_FEEDBACK_NAME, CMD_ERROR_VAR_NAME } from './constants.js'
import type { SSHInstance } from './main.js'

export function updateActionDefinitions(self: SSHInstance): void {
	const setCommandError = (isError: boolean) => {
		self.setVariableValues({ [CMD_ERROR_VAR_NAME]: isError })
		self.checkFeedbacks(CMD_ERROR_FEEDBACK_NAME)
	}

	self.setActionDefinitions({
		execCommand: {
			name: 'Execute SSH Command',
			options: [
				{
					id: 'cmd',
					type: 'textinput',
					label: 'Command',
					tooltip:
						'Executes command(s) on the remove server. You can execute multiple commands asynchronously if you separate them with \\n.\nSee help page for more info.',
					useVariables: true,
				},
			],
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				const sshClient = self.sshClient
				if (!sshClient || !self.sshReady) {
					self.log('warn', 'Cannot execute command, SSH connection is not ready')
					setCommandError(true)
					return
				}

				// Companion resolves useVariables options before invoking the callback.
				const cmdParsed = String(event.options.cmd ?? '')

				// we need to check for line breaks and execute each line as a separate command
				// NOTE: if you need \n to be in the string without a linefeed, you can use \\n to escape \n representing linefeed
				const currentCmds = cmdParsed.split(/\\*(?<!\\)\\n/g)

				for (const element of currentCmds) {
					// make sure to replace any \\n with a regular \n
					const currentCmd = element.replace(/\\\\n/g, '\\n')
					if (!currentCmd.trim()) continue

					self.log('debug', 'Executing command: ' + currentCmd)

					try {
						sshClient.exec(currentCmd, (err, stream) => {
							if (err) {
								self.log('error', 'Command: ' + currentCmd + ' failed to execute: ' + err.message)
								setCommandError(true)
								return
							}

							stream.stderr.on('data', (data: Buffer) => {
								// here is where a STDERR happened
								setCommandError(true)
								self.log('error', 'Command: ' + currentCmd + ' wrote to STDERR: ' + data.toString())
							})

							stream.on('exit', (code: number | null) => {
								if (code !== 0) {
									// we have an error code that is not 0 coming back, show error status
									setCommandError(true)
									self.log('error', 'Command: ' + currentCmd + ' exited with error code: ' + code)
								}
							})

							stream.on('data', (data: Buffer) => {
								self.log('debug', data.toString())
							})

							stream.on('error', (e: Error) => {
								self.log('error', 'Command: ' + currentCmd + ' stream error: ' + e.message)
								setCommandError(true)
							})
						})
					} catch (e) {
						self.log('error', 'Command: ' + currentCmd + ' failed to execute: ' + e)
						setCommandError(true)
					}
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
					tooltip:
						'Execute command(s) on the remote server using a shell session. You can execute multiple commands sequentially if you separate them with \\n.\nSee help page for more info.',
					useVariables: true,
				},
			],
			callback: async (event) => {
				// make sure that we start our execution status as OK
				setCommandError(false)

				const sshClient = self.sshClient
				if (!sshClient || !self.sshReady) {
					self.log('warn', 'Cannot execute command, SSH connection is not ready')
					setCommandError(true)
					return
				}

				// Companion resolves useVariables options before invoking the callback.
				const cmdParsed = String(event.options.cmd ?? '')

				self.log('debug', 'Executing advanced command: ' + cmdParsed)

				try {
					sshClient.shell((err, stream) => {
						if (err) {
							self.log('error', 'Failed to open shell session: ' + err.message)
							setCommandError(true)
							return
						}

						stream
							.on('close', (code: number | null | undefined) => {
								self.log('debug', 'stream closed with code: ' + code)
								if (code !== 0) {
									setCommandError(true)
								}
							})
							.on('data', (data: Buffer) => {
								self.log('debug', data.toString())
							})
							.on('error', (e: Error) => {
								self.log('error', 'Stream error: ' + e.message)
								setCommandError(true)
								sshClient.end()
							})

						// we need to check for line breaks and execute each line as a separate command
						// NOTE: if you need \n to be in the string without a linefeed, you can use \\n to escape \n representing linefeed
						let currentCmd = cmdParsed.replace(/\\*(?<!\\)\\n/g, '\n')

						// make sure to replace any \\n with a regular \n
						currentCmd = currentCmd.replace(/\\\\n/g, '\\n')

						// make sure to concat a \nexit\n at the end, so that we can end the shell session when we are done executing commands
						currentCmd = currentCmd + '\nexit\n'

						self.log('debug', 'Executing command: ' + currentCmd)
						stream.end(currentCmd)
					})
				} catch (e) {
					self.log('error', 'Failed to open shell session: ' + e)
					setCommandError(true)
				}
			},
		},
	})
}
