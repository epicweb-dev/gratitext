const placeholders: Record<string, string> = {
	NODE_ENV: 'production',
	DATABASE_PATH: 'kody-storage',
	DATABASE_URL: 'kody-storage',
	CACHE_DATABASE_PATH: 'kody-storage',
	SESSION_SECRET: 'kody-spike-placeholder',
	INTERNAL_COMMAND_TOKEN: 'kody-spike-placeholder',
	HONEYPOT_SECRET: 'kody-spike-placeholder',
	TWILIO_TOKEN: 'kody-credential',
	TWILIO_SID: 'kody-credential',
	STRIPE_SECRET_KEY: 'kody-credential',
	STRIPE_BASIC_PAYMENT_LINK: 'kody-spike-placeholder',
	STRIPE_BASIC_PRODUCT: 'kody-spike-placeholder',
	STRIPE_PREMIUM_PAYMENT_LINK: 'kody-spike-placeholder',
	STRIPE_PREMIUM_PRODUCT: 'kody-spike-placeholder',
}

globalThis.process ??= { env: {} } as any
for (const [key, value] of Object.entries(placeholders)) {
	process.env[key] ??= value
}

export const envInstalled = true
