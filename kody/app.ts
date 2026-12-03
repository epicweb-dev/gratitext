import './env.ts'
import { createRequestHandler, type ServerBuild } from 'react-router'
// @ts-expect-error built by `bun run build:kody`
import * as build from '../build-kody/server/index.js'

const serverBuild = build as unknown as ServerBuild
const handleRequest = createRequestHandler(serverBuild, 'production')

export default {
	async fetch(request: Request) {
		return handleRequest(request, { serverBuild })
	},
}
