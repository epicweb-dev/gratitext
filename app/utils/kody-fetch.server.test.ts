import { expect, mock, test } from 'bun:test'
import { type ServerBuild } from 'react-router'

const appRateLimit = mock(
	async (_input: {
		key: string
		limit: number
		windowSeconds: number
		edge?: boolean
	}) => ({
		allowed: false,
		retryAfterSeconds: 30,
	}),
)
const twilioSign = mock(async () => 'valid-sig')
await mock.module('kody:runtime', () => ({
	kody: { appRateLimit },
	credential: async (key: string) => {
		expect(key).toBe('twilio')
		return { sign: twilioSign }
	},
}))

const { handleKodyFetch } = await import('../../kody/fetch.ts')
const origin = 'https://gratitext--kentcdodds.kody.run'
const serverBuild = {} as ServerBuild
const handleRequest = async () => new Response('USER_DATA')

test.each([
	new Request(`${origin}/`),
	new Request(`${origin}/?x=1`),
	new Request(`${origin}/`, { method: 'HEAD' }),
])(
	'serves anonymous home requests without storage or limiter RPCs: %s',
	async (request) => {
		const loadConfig = mock(async () => {})
		const rateLimit = mock(async () => null)
		const response = await handleKodyFetch(request, {
			loadConfig,
			serverBuild,
			handleRequest,
			rateLimit,
		})

		expect(response.status).toBe(200)
		expect(await response.text()).toBe('USER_DATA')
		expect(response.headers.get('Server-Timing')).not.toContain('gt_cfg;dur=')
		expect(response.headers.get('Server-Timing')).not.toContain('gt_rl;dur=')
		expect(loadConfig).not.toHaveBeenCalled()
		expect(rateLimit).not.toHaveBeenCalled()
	},
)

test.each([
	new Request(`${origin}/`, { headers: { Cookie: 'session=test' } }),
	new Request(`${origin}/`, { headers: { Authorization: 'Bearer test' } }),
	new Request(`${origin}/login`),
	new Request(`${origin}/signup`),
	new Request(`${origin}/verify`),
	new Request(`${origin}/login.data`),
	new Request(`${origin}/login`, { method: 'HEAD' }),
	new Request(`${origin}/login`, { method: 'OPTIONS' }),
])(
	'loads config without rate limiting other read requests: %s',
	async (request) => {
		const calls: string[] = []
		const rateLimit = mock(async () => null)
		const response = await handleKodyFetch(request, {
			loadConfig: async () => {
				calls.push('config')
			},
			serverBuild,
			handleRequest: async () => {
				calls.push('handler')
				return handleRequest()
			},
			rateLimit,
		})

		expect(response.status).toBe(200)
		expect(response.headers.get('Server-Timing')).toContain('gt_cfg;dur=')
		expect(response.headers.get('Server-Timing')).not.toContain('gt_rl;dur=')
		expect(calls).toEqual(['config', 'handler'])
		expect(rateLimit).not.toHaveBeenCalled()
	},
)

test('does not load config or rate limit apex-host redirects', async () => {
	const loadConfig = mock(async () => {})
	const rateLimit = mock(async () => null)
	const response = await handleKodyFetch(
		new Request(`${origin}/`, {
			headers: { 'x-forwarded-host': 'gratitext.app' },
		}),
		{
			loadConfig,
			serverBuild,
			handleRequest,
			rateLimit,
		},
	)

	expect(response.status).toBe(301)
	expect(response.headers.get('Location')).toBe('https://www.gratitext.app/')
	expect(loadConfig).not.toHaveBeenCalled()
	expect(rateLimit).not.toHaveBeenCalled()
})

test.each([
	['/login', 'auth', 7],
	['/signup.data', 'auth', 7],
	['/forgot-password', 'auth', 7],
	['/reset-password', 'auth', 7],
	['/verify', 'auth', 7],
	['/recipients/new', 'write', 20],
] as const)(
	'rate limits POST %s before accessing config or calling the handler',
	async (path, tier, limit) => {
		appRateLimit.mockClear()
		const loadConfig = mock(async () => {})
		const routeHandler = mock(handleRequest)
		const response = await handleKodyFetch(
			new Request(`${origin}${path}`, {
				method: 'POST',
				headers: { 'CF-Connecting-IP': '192.0.2.1' },
			}),
			{ loadConfig, serverBuild, handleRequest: routeHandler },
		)

		expect(appRateLimit).toHaveBeenCalledTimes(1)
		expect(appRateLimit).toHaveBeenCalledWith({
			key: `${tier}:192.0.2.1`,
			limit,
			windowSeconds: 60,
			edge: true,
		})
		expect(response.status).toBe(429)
		expect(response.headers.get('Retry-After')).toBe('30')
		expect(response.headers.get('Server-Timing')).toContain('gt_rl;dur=')
		expect(await response.text()).not.toContain('USER_DATA')
		expect(loadConfig).not.toHaveBeenCalled()
		expect(routeHandler).not.toHaveBeenCalled()
	},
)

test('loads config and calls the handler for an allowed write', async () => {
	const calls: string[] = []
	const response = await handleKodyFetch(
		new Request(`${origin}/login`, { method: 'POST' }),
		{
			loadConfig: async () => {
				calls.push('config')
			},
			serverBuild,
			handleRequest: async () => {
				calls.push('handler')
				return handleRequest()
			},
			rateLimit: async () => {
				calls.push('rateLimit')
				return null
			},
		},
	)
	expect(response.status).toBe(200)
	expect(calls).toEqual(['rateLimit', 'config', 'handler'])
})

test('handles POST /sms on apex host without redirecting and verifies X-Twilio-Signature', async () => {
	twilioSign.mockClear()
	const loadConfig = mock(async () => {})
	const rateLimit = mock(async () => null)

	const bad = await handleKodyFetch(
		new Request(`${origin}/sms`, {
			method: 'POST',
			headers: {
				'x-forwarded-host': 'gratitext.app',
				'x-forwarded-proto': 'https',
				'Content-Type': 'application/x-www-form-urlencoded',
				'X-Twilio-Signature': 'wrong-sig',
			},
			body: 'From=%2B15551234567&Body=HELLO',
		}),
		{ loadConfig, serverBuild, handleRequest, rateLimit },
	)
	expect(bad.status).toBe(401)
	expect(loadConfig).not.toHaveBeenCalled()

	const ok = await handleKodyFetch(
		new Request(`${origin}/sms`, {
			method: 'POST',
			headers: {
				'x-forwarded-host': 'gratitext.app',
				'x-forwarded-proto': 'https',
				'Content-Type': 'application/x-www-form-urlencoded',
				'X-Twilio-Signature': 'valid-sig',
			},
			body: 'From=%2B15551234567&Body=HELLO',
		}),
		{ loadConfig, serverBuild, handleRequest, rateLimit },
	)
	expect(ok.status).toBe(200)
	expect(ok.headers.get('Content-Type')).toBe('text/xml')
	expect(await ok.text()).toContain('<Response></Response>')
	expect(loadConfig).toHaveBeenCalledTimes(1)
	expect(twilioSign).toHaveBeenCalledWith({
		type: 'hmac',
		algorithm: 'hmac-sha1',
		encoding: 'base64',
		host: 'gratitext.app',
		payload: {
			type: 'url.form-sorted',
			url: 'https://gratitext.app/sms',
			body: 'From=%2B15551234567&Body=HELLO',
		},
	})
})
