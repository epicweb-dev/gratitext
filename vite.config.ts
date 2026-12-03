import { reactRouter } from '@react-router/dev/vite'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { glob } from 'glob'
import { defineConfig, type UserConfig } from 'vite'
import { kodyStubs } from './kody/vite-plugin.ts'

const MODE = process.env.NODE_ENV
const KODY_BUILD = Boolean(process.env.KODY_BUILD)

export default defineConfig(async (config) => {
	const define: Record<string, string> = {}
	if (KODY_BUILD && config.isSsrBuild) {
		define['process.env.NODE_ENV'] = '"production"'
		define['process.env'] = 'globalThis.process.env'
		define['process.env.KODY_BUILD'] = '"true"'
	} else if (process.env.KODY_DEBUG) {
		define['process.env.NODE_ENV'] = '"development"'
	}

	const viteConfig: UserConfig = {
		base: KODY_BUILD ? '/_assets/' : undefined,
		// Vite's webworker SSR target inlines process.env as {}; read it at run time.
		define: Object.keys(define).length ? define : undefined,
		ssr: KODY_BUILD
			? {
					target: 'webworker',
					external: ['kody:runtime', 'kysely', 'react-router', 'react', 'react-dom'],
					noExternal: true,
					resolve: {
						conditions: [
							'workerd',
							'worker',
							'module',
							'import',
							'development|production',
						],
					},
				}
			: undefined,
		build: {
			commonjsOptions: KODY_BUILD ? { esmExternals: true } : undefined,
			cssMinify: MODE === 'production',
			minify: KODY_BUILD && !process.env.KODY_DEBUG ? true : undefined,
			manifest: KODY_BUILD ? true : undefined,

			rollupOptions: {
				input: config.isSsrBuild && !KODY_BUILD ? './server/app.ts' : undefined,
				external: [
					/kody:runtime/,
					/node:.*/,
					/bun:.*/,
					'stream',
					'crypto',
					'fsevents',
				],
			},

			assetsInlineLimit: (source: string) => {
				if (source.endsWith('sprite.svg')) {
					return false
				}
			},

			sourcemap: !KODY_BUILD,
		},
		server: {
			watch: {
				ignored: ['**/playwright-report/**'],
			},
		},
		plugins: [
			KODY_BUILD ? kodyStubs() : null,
			tailwindcss(),
			reactRouter(),
			process.env.SENTRY_AUTH_TOKEN
				? sentryVitePlugin({
						disable: MODE !== 'production',
						authToken: process.env.SENTRY_AUTH_TOKEN,
						org: process.env.SENTRY_ORG,
						project: process.env.SENTRY_PROJECT,
						release: {
							name: process.env.COMMIT_SHA,
							setCommits: {
								auto: true,
							},
						},
						sourcemaps: {
							filesToDeleteAfterUpload: await glob(['./build/**/*.map']),
						},
					})
				: null,
		],
	}
	return viteConfig
})
