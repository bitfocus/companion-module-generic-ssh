import { CMD_ERROR_VAR_NAME } from './constants.js'
import type { SSHInstance } from './main.js'

export function initVariables(self: SSHInstance): void {
	self.setVariableDefinitions([{ variableId: CMD_ERROR_VAR_NAME, name: 'Command Error' }])
	self.setVariableValues({ [CMD_ERROR_VAR_NAME]: false })
}
