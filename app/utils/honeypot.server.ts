import { Honeypot, SpamError } from 'remix-utils/honeypot/server'

// Created on first use: Workers forbid random bytes at module load.
let instance: Honeypot | undefined
function getHoneypot() {
	instance ??= new Honeypot({
		validFromFieldName: process.env.NODE_ENV === 'test' ? null : undefined,
		encryptionSeed: process.env.HONEYPOT_SECRET,
	})
	return instance
}

export const honeypot = {
	getInputProps: (...args: Parameters<Honeypot['getInputProps']>) =>
		getHoneypot().getInputProps(...args),
	check: (formData: FormData) => getHoneypot().check(formData),
}

export async function checkHoneypot(formData: FormData) {
	try {
		await honeypot.check(formData)
	} catch (error) {
		if (error instanceof SpamError) {
			throw new Response('Form not submitted properly', { status: 400 })
		}
		throw error
	}
}
