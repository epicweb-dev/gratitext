import { kody } from 'kody:runtime'
import { type AppLoadContext, type ServerBuild } from 'react-router'
import { type KodyRequestTiming } from './request-timing.ts'

const APEX_HOST = 'gratitext.app'
const CANONICAL_HOST = `www.${APEX_HOST}`

type RequestHandler = (
	request: Request,
	loadContext: AppLoadContext,
) => Promise<Response>

export type EarlyRateLimit = Promise<
	{ ok: true; response: Response | null } | { ok: false; error: unknown }
>

function createCspNonce() {
	const bytes = crypto.getRandomValues(new Uint8Array(16))
	return btoa(String.fromCharCode(...bytes))
}

function createRedirectResponse(location: string, status: number) {
	return new Response(null, { status, headers: { Location: location } })
}

function createCsp(nonce: string) {
	const connectSources = [
		process.env.SENTRY_DSN ? '*.sentry.io' : null,
		"'self'",
	].filter(Boolean)

	return [
		`connect-src ${connectSources.join(' ')}`,
		"font-src 'self'",
		"frame-src 'self'",
		"img-src 'self' data:",
		`script-src 'strict-dynamic' 'self' 'nonce-${nonce}'`,
		`script-src-attr 'nonce-${nonce}'`,
		"default-src 'self'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'self'",
		"object-src 'none'",
		"style-src 'self' https: 'unsafe-inline'",
	].join(';')
}

function addHelmetHeaders(response: Response, nonce: string) {
	const headers = new Headers(response.headers)
	headers.set('Content-Security-Policy-Report-Only', createCsp(nonce))
	headers.set('Cross-Origin-Opener-Policy', 'same-origin')
	headers.set('Cross-Origin-Resource-Policy', 'same-origin')
	headers.set('Origin-Agent-Cluster', '?1')
	headers.set('Referrer-Policy', 'same-origin')
	headers.set(
		'Strict-Transport-Security',
		'max-age=31536000; includeSubDomains',
	)
	headers.set('X-Content-Type-Options', 'nosniff')
	headers.set('X-DNS-Prefetch-Control', 'off')
	headers.set('X-Download-Options', 'noopen')
	headers.set('X-Frame-Options', 'SAMEORIGIN')
	headers.set('X-Permitted-Cross-Domain-Policies', 'none')
	headers.set('X-XSS-Protection', '0')
	if (process.env.ALLOW_INDEXING === 'false') {
		headers.set('X-Robots-Tag', 'noindex, nofollow')
	}

	return new Response(response.body, {
		headers,
		status: response.status,
		statusText: response.statusText,
	})
}

export function isEarlyRateLimitEligible(request: Request) {
	const url = new URL(request.url)
	const host = request.headers.get('x-forwarded-host') ?? url.host

	return (
		request.method === 'GET' &&
		url.pathname === '/' &&
		url.search === '' &&
		host !== APEX_HOST &&
		!request.headers.has('cookie') &&
		!request.headers.has('authorization')
	)
}

export function startEarlyRateLimit(
	request: Request,
	timing: KodyRequestTiming,
	rateLimit = checkRateLimit,
): EarlyRateLimit | undefined {
	if (!isEarlyRateLimitEligible(request)) return undefined

	const startedAt = performance.now()
	return rateLimit(request, new URL(request.url).pathname).then(
		(response) => {
			timing.rateLimitDuration = performance.now() - startedAt
			return { ok: true, response }
		},
		(error: unknown) => {
			timing.rateLimitDuration = performance.now() - startedAt
			return { ok: false, error }
		},
	)
}

export async function handleKodyRequest(
	request: Request,
	serverBuild: ServerBuild,
	handleRequest: RequestHandler,
	timing: KodyRequestTiming,
	earlyRateLimit?: EarlyRateLimit,
	rateLimit = checkRateLimit,
) {
	const url = new URL(request.url)
	const host = request.headers.get('x-forwarded-host') ?? url.host
	const originalUrl = `${url.pathname}${url.search}`

	if (host === APEX_HOST) {
		return createRedirectResponse(
			`https://${CANONICAL_HOST}${originalUrl}`,
			301,
		)
	}

	if (
		(request.method === 'GET' || request.method === 'HEAD') &&
		url.pathname.endsWith('/') &&
		url.pathname.length > 1
	) {
		const safePath = url.pathname.slice(0, -1).replace(/\/+/g, '/')
		return createRedirectResponse(`${safePath}${url.search}`, 302)
	}

	if (earlyRateLimit) {
		const result = await earlyRateLimit
		if (!result.ok) throw result.error
		if (result.response) return result.response
	} else {
		const rateLimitStartedAt = performance.now()
		const rateLimitResponse = await rateLimit(request, url.pathname)
		timing.rateLimitDuration = performance.now() - rateLimitStartedAt
		if (rateLimitResponse) return rateLimitResponse
	}

	const cspNonce = createCspNonce()
	const requestStartedAt = performance.now()
	const response = await handleRequest(request, { cspNonce, serverBuild })
	timing.requestDuration = performance.now() - requestStartedAt
	return addHelmetHeaders(response, cspNonce)
}

export async function checkRateLimit(request: Request, path: string) {
	const sensitivePaths = [
		'/login',
		'/signup',
		'/verify',
		'/admin',
		'/onboarding',
		'/reset-password',
		'/settings/profile',
		'/resources/login',
		'/resources/verify',
	]
	const isSafeMethod = request.method === 'GET' || request.method === 'HEAD'
	const tier =
		isSafeMethod && !path.includes('/verify')
			? 'read'
			: isSafeMethod || sensitivePaths.some((value) => path.includes(value))
				? 'auth'
				: 'write'
	const limit = tier === 'read' ? 500 : tier === 'auth' ? 7 : 20
	const ip = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown'
	const result = await kody.appRateLimit({
		key: `${tier}:${ip}`,
		limit,
		windowSeconds: 60,
	})
	if (result.allowed) return null
	return new Response('Too many requests, please try again later.', {
		status: 429,
		headers: { 'Retry-After': String(result.retryAfterSeconds) },
	})
}
