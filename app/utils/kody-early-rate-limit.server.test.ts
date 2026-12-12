import { expect, mock, test } from 'bun:test'
import { type ServerBuild } from 'react-router'

await mock.module('kody:runtime', () => ({
	kody: {
		appRateLimit: async () => ({
			allowed: true,
			retryAfterSeconds: 0,
		}),
	},
}))

const { handleKodyFetch } = await import('../../kody/fetch.ts')
const { isEarlyRateLimitEligible } = await import(
	'../../kody/middleware.ts'
)

const origin = 'https://gratitext--kentcdodds.kody.run'
const serverBuild = {} as ServerBuild

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise
		reject = rejectPromise
	})
	return { promise, resolve, reject }
}

function createHandleRequest(onCall: () => void = () => {}) {
	return async () => {
		onCall()
		return new Response('USER_DATA')
	}
}

test('starts anonymous root GET rate limiting before config resolves', async () => {
	const config = deferred<void>()
	const calls: string[] = []
	const fetchPromise = handleKodyFetch(new Request(`${origin}/`), {
		loadConfig: () => {
			calls.push('loadConfig')
			return config.promise
		},
		serverBuild,
		handleRequest: createHandleRequest(),
		rateLimit: async (_request, path) => {
			calls.push(`rateLimit:${path}`)
			return null
		},
	})

	expect(calls).toEqual(['rateLimit:/', 'loadConfig'])
	config.resolve()

	const response = await fetchPromise
	expect(response.status).toBe(200)
	expect(await response.text()).toBe('USER_DATA')
	expect(response.headers.get('Server-Timing')).toContain('gt_cfg;dur=')
	expect(response.headers.get('Server-Timing')).toContain('gt_rl;dur=')
})

test('keeps ineligible requests serialized behind config loading', async () => {
	const requests = [
		new Request(`${origin}/`, { headers: { Cookie: 'session=test' } }),
		new Request(`${origin}/`, {
			headers: { Authorization: 'Bearer test' },
		}),
		new Request(`${origin}/login`),
		new Request(`${origin}/?x=1`),
		new Request(`${origin}/`, { method: 'POST' }),
	]

	for (const request of requests) {
		const config = deferred<void>()
		const calls: string[] = []
		const fetchPromise = handleKodyFetch(request, {
			loadConfig: () => {
				calls.push('loadConfig')
				return config.promise
			},
			serverBuild,
			handleRequest: createHandleRequest(),
			rateLimit: async () => {
				calls.push('rateLimit')
				return null
			},
		})

		expect(calls).toEqual(['loadConfig'])
		config.resolve()
		const response = await fetchPromise
		expect(response.status).toBe(200)
		expect(calls).toEqual(['loadConfig', 'rateLimit'])
	}
})

test('does not rate limit apex-host redirects', async () => {
	const request = new Request(`${origin}/`, {
		headers: { 'x-forwarded-host': 'gratitext.app' },
	})
	let rateLimitCalls = 0

	expect(isEarlyRateLimitEligible(request)).toBe(false)

	const response = await handleKodyFetch(request, {
		loadConfig: async () => {},
		serverBuild,
		handleRequest: createHandleRequest(),
		rateLimit: async () => {
			rateLimitCalls++
			return null
		},
	})

	expect(response.status).toBe(301)
	expect(response.headers.get('Location')).toBe(
		'https://www.gratitext.app/',
	)
	expect(rateLimitCalls).toBe(0)
})

test('returns an early 429 without calling the request handler', async () => {
	let handleRequestCalls = 0
	const response = await handleKodyFetch(new Request(`${origin}/`), {
		loadConfig: async () => {},
		serverBuild,
		handleRequest: createHandleRequest(() => {
			handleRequestCalls++
		}),
		rateLimit: async () => new Response('limited', { status: 429 }),
	})

	expect(response.status).toBe(429)
	expect(await response.text()).not.toContain('USER_DATA')
	expect(handleRequestCalls).toBe(0)
})

test('propagates an early rate-limit rejection without calling the handler', async () => {
	const error = new Error('rate limit failed')
	let handleRequestCalls = 0
	const response = handleKodyFetch(new Request(`${origin}/`), {
		loadConfig: async () => {},
		serverBuild,
		handleRequest: createHandleRequest(() => {
			handleRequestCalls++
		}),
		rateLimit: async () => {
			throw error
		},
	})

	await expect(response).rejects.toBe(error)
	expect(handleRequestCalls).toBe(0)
})

test('a config rejection does not leave an early limiter rejection unhandled', async () => {
	const configError = new Error('config failed')
	const rateLimitError = new Error('rate limit failed')
	const unhandledRejections: unknown[] = []
	const onUnhandledRejection = (error: unknown) => {
		unhandledRejections.push(error)
	}
	let rateLimitCalls = 0
	process.on('unhandledRejection', onUnhandledRejection)

	try {
		const response = handleKodyFetch(new Request(`${origin}/`), {
			loadConfig: async () => {
				throw configError
			},
			serverBuild,
			handleRequest: createHandleRequest(),
			rateLimit: async () => {
				rateLimitCalls++
				throw rateLimitError
			},
		})

		await expect(response).rejects.toBe(configError)
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(rateLimitCalls).toBe(1)
		expect(unhandledRejections).toEqual([])
	} finally {
		process.off('unhandledRejection', onUnhandledRejection)
	}
})

test('early rate-limit eligibility checks every required request condition', () => {
	expect(isEarlyRateLimitEligible(new Request(`${origin}/`))).toBe(true)
	expect(
		isEarlyRateLimitEligible(
			new Request(`${origin}/`, { method: 'POST' }),
		),
	).toBe(false)
	expect(isEarlyRateLimitEligible(new Request(`${origin}/login`))).toBe(false)
	expect(isEarlyRateLimitEligible(new Request(`${origin}/?x=1`))).toBe(false)
	expect(
		isEarlyRateLimitEligible(
			new Request(`${origin}/`, {
				headers: { 'x-forwarded-host': 'gratitext.app' },
			}),
		),
	).toBe(false)
	expect(
		isEarlyRateLimitEligible(
			new Request(`${origin}/`, { headers: { Cookie: 'session=test' } }),
		),
	).toBe(false)
	expect(
		isEarlyRateLimitEligible(
			new Request(`${origin}/`, {
				headers: { Authorization: 'Bearer test' },
			}),
		),
	).toBe(false)
})
