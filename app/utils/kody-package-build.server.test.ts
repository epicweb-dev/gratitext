import { expect, test } from 'bun:test'
import { build } from 'vite'

test('the Kody package build preserves runtime session configuration from the SSR bundle', async () => {
	const entry = 'virtual:ssr-session-config'
	const bundle = await build({
		configFile: new URL('../../kody/package.vite.config.ts', import.meta.url)
			.pathname,
		logLevel: 'silent',
		build: { write: false, rollupOptions: { input: entry } },
		plugins: [
			{
				name: 'ssr-session-config',
				resolveId: (id) => (id === entry ? `\0${id}` : null),
				load: (id) =>
					id === `\0${entry}`
						? `export function sessionConfig() {
							return [
								globalThis.process.env.KODY_COOKIE_PREFIX,
								globalThis.process.env.SESSION_SECRET,
							]
						}`
						: null,
			},
		],
	})

	if (!('output' in bundle)) throw new Error('Expected a single build output')
	const [chunk] = bundle.output
	if (chunk?.type !== 'chunk') throw new Error('Expected an SSR entry chunk')
	expect(chunk.code).toContain('globalThis.process.env.KODY_COOKIE_PREFIX')
	expect(chunk.code).toContain('globalThis.process.env.SESSION_SECRET')
})
