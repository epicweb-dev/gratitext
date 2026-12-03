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

export default defineConfig({
	root,
	publicDir: false,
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
				'jobs/send-due-texts': resolve(root, 'kody/jobs/send-due-texts.ts'),
				'webhooks/twilio-sms': resolve(root, 'kody/webhooks/twilio-sms.ts'),
				migrate: resolve(root, 'kody/migrate.ts'),
				'data-import': resolve(root, 'kody/data-import.ts'),
			},
			external: [/^kody:runtime$/],
			output: {
				format: 'es',
				entryFileNames: '[name].js',
				chunkFileNames: 'chunks/[name]-[hash].js',
			},
		},
	},
	plugins: [kodyStubs(), rewriteBuiltChunks()],
})
