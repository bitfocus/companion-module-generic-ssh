import type SSHInstance from './main.js'
import { CMD_ERROR_FEEDBACK_NAME, CMD_ERROR_VAR_NAME } from './constants.js'

export type FeedbacksSchema = {
	[CMD_ERROR_FEEDBACK_NAME]: {
		type: 'boolean'
		options: Record<string, never>
	}
}

export function updateFeedbackDefinitions(self: SSHInstance): void {
	self.setFeedbackDefinitions({
		[CMD_ERROR_FEEDBACK_NAME]: {
			name: 'Command Error',
			type: 'boolean',
			description:
				'Active when the last command(s) run by any action of this connection failed, for example exited with a non 0 code or wrote to STDERR.',
			defaultStyle: {
				bgcolor: 0xff0000,
				color: 0x000000,
			},
			options: [],
			callback: () => {
				const returnedError = self.getVariableValue(CMD_ERROR_VAR_NAME)
				return !!returnedError
			},
		},
	})
}
