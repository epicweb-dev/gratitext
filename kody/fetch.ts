import { type AppLoadContext, type ServerBuild } from 'react-router'
import {
	checkRateLimit,
	handleKodyRequest,
	startEarlyRateLimit,
} from './middleware.ts'
import {
	appendRequestTiming,
	createRequestTiming,
	withRequestTiming,
} from './request-timing.ts'

type RequestHandler = (
	request: Request,
	loadContext: AppLoadContext,
) => Promise<Response>

export async function handleKodyFetch(
	request: Request,
	{
		loadConfig,
		serverBuild,
		handleRequest,
		rateLimit = checkRateLimit,
	}: {
		loadConfig: () => Promise<unknown>
		serverBuild: ServerBuild
		handleRequest: RequestHandler
		rateLimit?: typeof checkRateLimit
	},
) {
	const timing = createRequestTiming()
	return withRequestTiming(timing, async () => {
		const earlyRateLimit = startEarlyRateLimit(request, timing, rateLimit)
		const configStartedAt = performance.now()
		await loadConfig()
		timing.configDuration = performance.now() - configStartedAt
		globalThis.ENV = {
			MODE: process.env.NODE_ENV,
			SENTRY_DSN: process.env.SENTRY_DSN,
			ALLOW_INDEXING: process.env.ALLOW_INDEXING,
			COOKIE_PREFIX: process.env.KODY_COOKIE_PREFIX,
		}
		const response = await handleKodyRequest(
			request,
			serverBuild,
			handleRequest,
			timing,
			earlyRateLimit,
			rateLimit,
		)
		return appendRequestTiming(response, timing)
	})
}
