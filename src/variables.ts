import type { InstanceBase } from '@companion-module/base'
import { CMD_ERROR_VAR_NAME } from './constants.js'
import type { SSHConfig } from './config.js'

export function initVariables(self: InstanceBase<SSHConfig>): void {
	self.setVariableDefinitions([{ variableId: CMD_ERROR_VAR_NAME, name: 'Command Error' }])
	self.setVariableValues({ [CMD_ERROR_VAR_NAME]: false })
}
