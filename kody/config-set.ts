import { packageStorage } from 'kody:runtime'
import { fetchStripe } from './credential-fetch.ts'

const KEY = 'gratitext:config'
const ALLOWED = new Set([
	'STRIPE_BASIC_PRODUCT',
	'STRIPE_PREMIUM_PRODUCT',
	'STRIPE_BASIC_PAYMENT_LINK',
	'STRIPE_PREMIUM_PAYMENT_LINK',
	'TWILIO_SID',
	'SMS_LIVE',
])

type ConfigSetInput = {
	probeTwilio?: unknown
	probeStripe?: unknown
	values?: unknown
}

async function probeTwilio() {
	const response = await fetch(
		'https://api.twilio.com/2010-04-01/Accounts.json?PageSize=1',
		{
			headers: { Authorization: '{{secret:TWILIO_AUTH_HEADER}}' },
		},
	)
	return { status: response.status }
}

export default async function configSet(input: ConfigSetInput = {}) {
	if (input.probeTwilio === true) return probeTwilio()
	if (input.probeStripe === true) {
		const response = await fetchStripe(
			'https://api.stripe.com/v1/subscriptions?limit=1',
			{},
		)
		return { status: response.status }
	}

	const values = input.values
	if (!values || typeof values !== 'object' || Array.isArray(values)) {
		throw new Error('values must be an object of config keys')
	}

	const store = packageStorage()
	const raw: unknown = await store.get(KEY)
	let config: Record<string, unknown>
	if (raw == null) {
		config = {}
	} else if (typeof raw === 'string') {
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('Package config must be a string map.')
		}
		config = parsed as Record<string, unknown>
	} else if (typeof raw === 'object' && !Array.isArray(raw)) {
		config = { ...(raw as Record<string, unknown>) }
	} else {
		throw new Error('Package config must be JSON text.')
	}

	const written: string[] = []
	for (const [key, value] of Object.entries(values)) {
		if (!ALLOWED.has(key)) throw new Error(`key not allowed: ${key}`)
		if (typeof value !== 'string' || value.length === 0) {
			throw new Error(`bad value for ${key}`)
		}
		config[key] = value
		written.push(key)
	}
	await store.set(KEY, JSON.stringify(config))
	return { written: written.sort(), keys: Object.keys(config).sort() }
}
