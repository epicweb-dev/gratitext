import path from 'node:path'
import { type Plugin } from 'vite'

const stubbed = ['db.server.ts', 'cache.server.ts', 'litefs.server.ts', 'cron-runner.server.ts']
const stubDir = path.join(import.meta.dirname, 'stubs')

export function kodyStubs(): Plugin {
	return {
		name: 'kody-stubs',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (!importer || importer.startsWith(stubDir)) return null
			if (source === '@sentry/react-router' && this.environment.name === 'ssr') {
				return path.join(stubDir, 'sentry.ts')
			}
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
			if (!resolved) return null
			const file = resolved.id.split('?')[0]!
			const match = stubbed.find((name) => file.endsWith(`/app/utils/${name}`) || file.endsWith(`/app/utils/${name.replace(/\.ts$/, '')}`))
			return match ? path.join(stubDir, match) : null
		},
	}
}

