// package.json has sideEffects:false, so bare imports are dropped; env must load before the build.
import { createRequestHandler, type ServerBuild } from 'react-router'
// @ts-expect-error built by `bun run build:kody`
import * as build from '../build-kody/server/index.js'
import { loadKodyConfig } from './env.ts'
import { handleKodyRequest } from './middleware.ts'
import {
	appendRequestTiming,
	createRequestTiming,
	withRequestTiming,
} from './request-timing.ts'

const serverBuild = build as unknown as ServerBuild
const handleRequest = createRequestHandler(serverBuild, 'production')

export default {
	async fetch(request: Request) {
		const timing = createRequestTiming()
		return withRequestTiming(timing, async () => {
			const configStartedAt = performance.now()
			await loadKodyConfig()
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
			)
			return appendRequestTiming(response, timing)
		})
	},
}
