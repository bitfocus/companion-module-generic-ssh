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
				'Feedback that will activate when the last command(s) ran either returned a non 0 error code, or outputed any data to STDERR.',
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
