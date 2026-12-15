import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { kodyStubs } from './vite-plugin.ts'
import { rewriteWorkerBundle } from './worker-postbuild.ts'

const root = resolve(import.meta.dirname, '..')

function rewriteBuiltChunks(): Plugin {
	return {
		name: 'kody-worker-postbuild',
		generateBundle(_options, bundle) {
			for (const output of Object.values(bundle)) {
				if (output.type === 'chunk') {
					output.code = rewriteWorkerBundle(output.code)
				}
			}
		},
	}
}

function preloadServerRouteModules(): Plugin {
	return {
		name: 'kody-preload-server-route-modules',
		transform(code, id) {
			if (
				!id.includes('/node_modules/react-router/dist/') ||
				!code.includes('async function loadRouteModule(route, routeModulesCache)')
			) {
				return
			}

			const start = code.indexOf(
				'async function loadRouteModule(route, routeModulesCache) {',
			)
			const end = code.indexOf('\n}', start)
			if (start < 0 || end < 0) {
				throw new Error('Could not locate React Router route module loader')
			}

			return {
				code: `${code.slice(0, start)}async function loadRouteModule(route, routeModulesCache) {
	if (route.id in routeModulesCache) {
		return routeModulesCache[route.id]
	}
	throw new Error(\`Server route module "\${route.id}" is not in the preloaded build\`)
}${code.slice(end + 2)}`,
				map: null,
			}
		},
	}
}

export default defineConfig({
	root,
	publicDir: false,
	environments: {
		ssr: {
			// The prebuilt SSR bundle already reads globalThis.process.env at runtime.
			keepProcessEnv: true,
		},
	},
	define: {
		'process.env.NODE_ENV': '"production"',
		'process.env': 'globalThis.process.env',
		'process.env.KODY_BUILD': '"true"',
	},
	ssr: {
		target: 'webworker',
		external: ['kody:runtime'],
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
	},
	build: {
		ssr: true,
		outDir: resolve(root, 'dist-kody'),
		emptyOutDir: true,
		minify: true,
		manifest: false,
		sourcemap: false,
		commonjsOptions: { esmExternals: true },
		rollupOptions: {
			input: {
				app: resolve(root, 'kody/app.ts'),
				'credential-fetch': resolve(root, 'kody/credential-fetch.ts'),
				'jobs/send-due-texts': resolve(root, 'kody/jobs/send-due-texts.ts'),
				'webhooks/twilio-sms': resolve(root, 'kody/webhooks/twilio-sms.ts'),
				'twilio-sms-smoke': resolve(root, 'kody/twilio-sms-smoke.ts'),
				migrate: resolve(root, 'kody/migrate.ts'),
				'data-import': resolve(root, 'kody/data-import.ts'),
				'send-dry-run': resolve(root, 'kody/send-dry-run.ts'),
				'scheduled-text': resolve(root, 'kody/scheduled-text.ts'),
				'config-set': resolve(root, 'kody/config-set.ts'),
			},
			external: [/^kody:runtime$/],
			output: {
				format: 'es',
				entryFileNames: '[name].js',
				chunkFileNames: 'chunks/[name]-[hash].js',
			},
		},
	},
	plugins: [kodyStubs(), preloadServerRouteModules(), rewriteBuiltChunks()],
})
