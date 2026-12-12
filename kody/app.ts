import { createRequestHandler, type ServerBuild } from 'react-router'
import { getEnv } from '#app/utils/env.server.ts'
// @ts-expect-error built by `bun run build:kody`
import * as build from '../build-kody/server/index.js'
import { loadKodyConfig, setKodyPublicEnv } from './env.ts'
import { handleKodyFetch } from './fetch.ts'

const serverBuild = build as unknown as ServerBuild
const handleRequest = createRequestHandler(serverBuild, 'production')

export default {
	fetch(request: Request) {
		setKodyPublicEnv()
		globalThis.ENV = getEnv()
		return handleKodyFetch(request, {
			loadConfig: loadKodyConfig,
			serverBuild,
			handleRequest,
		})
	},
}
