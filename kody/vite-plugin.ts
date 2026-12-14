import path from 'node:path'
import { type Plugin } from 'vite'

const stubbed = [
	'cache.server.ts',
	'litefs.server.ts',
	'cron-runner.server.ts',
	'refresh-scheduled-texts.server.ts',
	'monitoring.client.tsx',
]
const stubDir = path.join(import.meta.dirname, 'stubs')
const kodyStorage = path.join(import.meta.dirname, 'storage.ts')
const kodyCredentialFetch = path.join(import.meta.dirname, 'credential-fetch.ts')

export function kodyStubs(): Plugin {
	return {
		name: 'kody-stubs',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (!importer || importer.startsWith(stubDir)) return null
			if (source.startsWith('@sentry/')) {
				return path.join(
					stubDir,
					this.environment.name === 'ssr' ? 'sentry.ts' : 'sentry.client.ts',
				)
			}
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
			if (!resolved) return null
			const file = resolved.id.split('?')[0]!
			if (file.endsWith('/app/utils/storage/sqlite.server.ts')) {
				return kodyStorage
			}
			if (file.endsWith('/app/utils/credential-fetch.server.ts')) {
				return kodyCredentialFetch
			}
			const match = stubbed.find((name) => file.endsWith(`/app/utils/${name}`) || file.endsWith(`/app/utils/${name.replace(/\.ts$/, '')}`))
			return match ? path.join(stubDir, match) : null
		},
	}
}
