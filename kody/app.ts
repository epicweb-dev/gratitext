// package.json has sideEffects:false, so bare imports are dropped; env must load before the build.
import { envInstalled } from './env.ts'
import { createRequestHandler, type ServerBuild } from 'react-router'
import { handleKodyRequest } from './middleware.ts'
// @ts-expect-error built by `bun run build:kody`
import * as build from '../build-kody/server/index.js'

const serverBuild = build as unknown as ServerBuild
const handleRequest = createRequestHandler(serverBuild, 'production')

if (!envInstalled) throw new Error('env not installed')

export default {
	async fetch(request: Request) {
		return handleKodyRequest(request, serverBuild, handleRequest)
	},
}
