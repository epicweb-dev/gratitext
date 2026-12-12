// package.json has sideEffects:false, so bare imports are dropped; env must load before the build.
import { createRequestHandler, type ServerBuild } from 'react-router'
// @ts-expect-error built by `bun run build:kody`
import * as build from '../build-kody/server/index.js'
import { loadKodyConfig } from './env.ts'
import { handleKodyFetch } from './fetch.ts'

const serverBuild = build as unknown as ServerBuild
const handleRequest = createRequestHandler(serverBuild, 'production')

export default {
	fetch(request: Request) {
		return handleKodyFetch(request, {
			loadConfig: loadKodyConfig,
			serverBuild,
			handleRequest,
		})
	},
}
