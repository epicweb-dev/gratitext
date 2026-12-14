import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test'

const configKey = 'gratitext:config'
const config = new Map<string, string>()
const packageStorage = {
	get: async (key: string) => config.get(key) ?? null,
	set: async (key: string, value: string) => {
		config.set(key, value)
	},
}

await mock.module('kody:runtime', () => ({
	credential: () => {
		throw new Error('Unexpected credential lookup')
	},
	packageStorage: () => packageStorage,
}))

const { default: configSet } = await import('../../kody/config-set.ts')

beforeEach(() => {
	config.clear()
})

afterAll(() => {
	mock.restore()
})

test('merges allowed config keys into the stored config', async () => {
	config.set(
		configKey,
		JSON.stringify({
			EXISTING_KEY: 'existing value',
			STRIPE_BASIC_PRODUCT: 'old product',
		}),
	)

	const result = await configSet({
		values: {
			TWILIO_SID: 'AC123',
			STRIPE_BASIC_PRODUCT: 'new product',
		},
	})

	expect(JSON.parse(config.get(configKey)!)).toEqual({
		EXISTING_KEY: 'existing value',
		STRIPE_BASIC_PRODUCT: 'new product',
		TWILIO_SID: 'AC123',
	})
	expect(result).toEqual({
		written: ['STRIPE_BASIC_PRODUCT', 'TWILIO_SID'],
		keys: ['EXISTING_KEY', 'STRIPE_BASIC_PRODUCT', 'TWILIO_SID'],
	})
})

test('rejects keys that are not allowed', async () => {
	await expect(
		configSet({ values: { UNALLOWED_KEY: 'value' } }),
	).rejects.toThrow('key not allowed: UNALLOWED_KEY')
})

test('rejects empty config values', async () => {
	await expect(
		configSet({ values: { TWILIO_SID: '' } }),
	).rejects.toThrow('bad value for TWILIO_SID')
})

test('rejects a values input that is not an object', async () => {
	for (const values of ['not an object', null, []]) {
		await expect(configSet({ values })).rejects.toThrow(
			'values must be an object of config keys',
		)
	}
})

test('returns key names only', async () => {
	const secretValue = 'must not be returned'
	const result = await configSet({
		values: { TWILIO_SID: secretValue },
	})

	expect(result).toEqual({
		written: ['TWILIO_SID'],
		keys: ['TWILIO_SID'],
	})
	expect(JSON.stringify(result)).not.toContain(secretValue)
})

test('probes Twilio only when explicitly requested', async () => {
	const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response(null, { status: 200 }),
	)

	try {
		const result = await configSet({ probeTwilio: true })
		expect(result).toEqual({ status: 200 })
		expect(fetch).toHaveBeenCalledTimes(1)
		expect(fetch.mock.calls[0]?.[0]).toBe(
			'https://api.twilio.com/2010-04-01/Accounts.json?PageSize=1',
		)
		expect(
			new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Authorization'),
		).toBe('{{secret:TWILIO_AUTH_HEADER}}')
	} finally {
		fetch.mockRestore()
	}
})
