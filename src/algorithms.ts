import { Ciphers, type SSHConfig } from './config.js'
import type ssh from 'ssh2'

export function createAlgorithmsObjectForSSH2(config: SSHConfig): ssh.Algorithms | undefined {
	let regex: RegExp

	switch (config.preferedCipher) {
		case Ciphers.AES256:
			regex = /aes256/i
			break
		case Ciphers.AES192:
			regex = /aes192/i
			break
		case Ciphers.AES128:
			regex = /aes128/i
			break
		case Ciphers.AUTO:
		default:
			return undefined
	}

	return {
		// ssh2 accepts a RegExp and any subset of append/prepend/remove at runtime, but @types/ssh2 is stricter than that
		cipher: {
			prepend: regex,
		} as unknown as ssh.Algorithms['cipher'],
	}
}
