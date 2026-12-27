const PEM_REGEX = /^(-----BEGIN [A-Z0-9 ]+-----)([\s\S]*?)(-----END [A-Z0-9 ]+-----)$/

/**
 * Restore the line breaks of a pasted private key.
 * The secret config field is a single line input, so the line breaks are removed or replaced with spaces when a key is
 * pasted into it, but ssh2 needs them to parse the key.
 *
 * Keys with PEM headers (such as older encrypted RSA keys, with a `Proc-Type` header) can't be rebuilt, so are returned unchanged.
 */
export function normalisePrivateKey(key: string): string {
	const trimmed = key.trim()

	const match = PEM_REGEX.exec(trimmed)
	if (!match) return trimmed

	const [, header, body, footer] = match
	if (body.includes(':')) return trimmed

	const base64 = body.replace(/\s+/g, '')
	const lines = base64.match(/.{1,64}/g) ?? []
	return [header, ...lines, footer].join('\n')
}
