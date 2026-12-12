import { type AppLoadContext, type ServerBuild } from 'react-router'
import { checkRateLimit, handleKodyRequest } from './middleware.ts'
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
		const response = await handleKodyRequest(
			request,
			serverBuild,
			handleRequest,
			timing,
			loadConfig,
			rateLimit,
		)
		return appendRequestTiming(response, timing)
	})
}
