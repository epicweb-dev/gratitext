import { credential, kody } from 'kody:runtime'
import { type AppLoadContext, type ServerBuild } from 'react-router'
import { handleSmsWebhook } from '../app/utils/sms-webhook.server.ts'
import { type KodyRequestTiming } from './request-timing.ts'

const APEX_HOST = 'gratitext.app'
const CANONICAL_HOST = `www.${APEX_HOST}`
const SMS_HOSTS = new Set([APEX_HOST, CANONICAL_HOST])

function timingSafeEqualStrings(a: string, b: string) {
	const encoder = new TextEncoder()
	const aBytes = encoder.encode(a)
	const bBytes = encoder.encode(b)
	if (aBytes.length !== bBytes.length) return false
	let diff = 0
	for (let i = 0; i < aBytes.length; i++) {
		diff |= aBytes[i]! ^ bBytes[i]!
	}
	return diff === 0
}

async function handlePublicTwilioSms(
	request: Request,
	host: string,
	url: URL,
	loadConfig: () => Promise<unknown>,
) {
	if (!SMS_HOSTS.has(host)) {
		return new Response('Invalid host', { status: 403 })
	}
	const signature = request.headers.get('X-Twilio-Signature')?.trim()
	if (!signature) {
		return new Response('Missing signature', { status: 401 })
	}
	const body = await request.text()
	const proto =
		request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
		url.protocol.replace(':', '')
	const publicUrl = `${proto}://${host}${url.pathname}${url.search}`
	const twilio = await credential('twilio')
	if (!twilio.sign) {
		return new Response('Twilio signing unavailable', { status: 500 })
	}
	const expected = await twilio.sign({
		type: 'hmac',
		algorithm: 'hmac-sha1',
		encoding: 'base64',
		host,
		payload: { type: 'url.form-sorted', url: publicUrl, body },
	})
	if (!timingSafeEqualStrings(signature, expected)) {
		return new Response('Invalid signature', { status: 401 })
	}
	await loadConfig()
	try {
		return await handleSmsWebhook(
			new Request(publicUrl, {
				method: 'POST',
				headers: request.headers,
				body,
			}),
		)
	} catch (error) {
		if (error instanceof Response) return error
		throw error
	}
}

type RequestHandler = (
	request: Request,
	loadContext: AppLoadContext,
) => Promise<Response>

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

export async function handleKodyRequest(
	request: Request,
	serverBuild: ServerBuild,
	handleRequest: RequestHandler,
	timing: KodyRequestTiming,
	loadConfig: () => Promise<unknown>,
	rateLimit = checkRateLimit,
) {
	const url = new URL(request.url)
	const host = request.headers.get('x-forwarded-host') ?? url.host
	const originalUrl = `${url.pathname}${url.search}`
	const isRead = request.method === 'GET' || request.method === 'HEAD'

	if (request.method === 'POST' && url.pathname === '/sms') {
		const rateLimitStartedAt = performance.now()
		const rateLimitResponse = await rateLimit(request, url.pathname)
		timing.rateLimitDuration = performance.now() - rateLimitStartedAt
		if (rateLimitResponse) return rateLimitResponse
		return handlePublicTwilioSms(request, host, url, loadConfig)
	}

	if (host === APEX_HOST) {
		return createRedirectResponse(
			`https://${CANONICAL_HOST}${originalUrl}`,
			301,
		)
	}

	if (
		isRead &&
		url.pathname.endsWith('/') &&
		url.pathname.length > 1
	) {
		const safePath = url.pathname.slice(0, -1).replace(/\/+/g, '/')
		return createRedirectResponse(`${safePath}${url.search}`, 302)
	}

	if (!isRead && request.method !== 'OPTIONS') {
		const rateLimitStartedAt = performance.now()
		const rateLimitResponse = await rateLimit(request, url.pathname)
		timing.rateLimitDuration = performance.now() - rateLimitStartedAt
		if (rateLimitResponse) return rateLimitResponse
	}

	const isAnonymousHome =
		isRead &&
		url.pathname === '/' &&
		!request.headers.has('cookie') &&
		!request.headers.has('authorization')
	if (!isAnonymousHome) {
		const configStartedAt = performance.now()
		await loadConfig()
		timing.configDuration = performance.now() - configStartedAt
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
		'/forgot-password',
		'/verify',
		'/admin',
		'/onboarding',
		'/reset-password',
		'/settings/profile',
		'/resources/login',
		'/resources/verify',
	]
	const tier = sensitivePaths.some((value) => path.includes(value))
		? 'auth'
		: 'write'
	const limit = tier === 'auth' ? 7 : 20
	const ip = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown'
	const result = await kody.appRateLimit({
		key: `${tier}:${ip}`,
		limit,
		windowSeconds: 60,
		edge: true,
	})
	if (result.allowed) return null
	return new Response('Too many requests, please try again later.', {
		status: 429,
		headers: { 'Retry-After': String(result.retryAfterSeconds) },
	})
}
