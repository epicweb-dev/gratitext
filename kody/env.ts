import { packageContext, packageStorage } from 'kody:runtime'

const configKey = 'gratitext:config'
const configKeys = [
	'STRIPE_BASIC_PRODUCT',
	'STRIPE_PREMIUM_PRODUCT',
	'STRIPE_BASIC_PAYMENT_LINK',
	'STRIPE_PREMIUM_PAYMENT_LINK',
	'TWILIO_SID',
	'SMS_LIVE',
] as const
const configTtl = 60_000
let cachedConfig: Record<string, string> | undefined
let cacheExpiresAt = 0

export function setKodyPublicEnv() {
	globalThis.process ??= { env: {} } as NodeJS.Process
	process.env.NODE_ENV = 'production'
	process.env.KODY_COOKIE_PREFIX = packageContext?.cookiePrefix ?? ''
}

export async function loadKodyConfig() {
	let config: Record<string, string>
	if (cachedConfig && Date.now() < cacheExpiresAt) {
		config = cachedConfig
	} else {
		const storage = packageStorage()
		const storedValue = await storage.get(configKey)
		if (storedValue === null || storedValue === undefined) {
			config = {}
		} else if (typeof storedValue === 'string') {
			const parsed: unknown = JSON.parse(storedValue)
			if (
				!parsed ||
				typeof parsed !== 'object' ||
				Array.isArray(parsed) ||
				Object.values(parsed).some((value) => typeof value !== 'string')
			) {
				throw new Error(`Package config at "${configKey}" must be a string map.`)
			}
			config = parsed as Record<string, string>
		} else {
			throw new Error(`Package config at "${configKey}" must be JSON text.`)
		}

		let changed = false
		for (const key of ['SESSION_SECRET', 'HONEYPOT_SECRET']) {
			if (!config[key]) {
				config[key] = generateSecret()
				changed = true
			}
		}
		if (changed || storedValue === null || storedValue === undefined) {
			await storage.set(configKey, JSON.stringify(config))
		}
		cachedConfig = config
		cacheExpiresAt = Date.now() + configTtl
	}

	setKodyPublicEnv()
	for (const key of ['SESSION_SECRET', 'HONEYPOT_SECRET', ...configKeys]) {
		const value = config[key]
		if (value) process.env[key] = value
		else delete process.env[key]
	}
	return config
}

function generateSecret() {
	return Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) =>
		value.toString(16).padStart(2, '0'),
	).join('')
}
