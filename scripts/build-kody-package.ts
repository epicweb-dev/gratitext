import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '..')
const dist = path.join(root, 'dist-kody')
await rm(dist, { recursive: true, force: true })

const build = Bun.spawnSync(
	['./node_modules/.bin/vite', 'build', '--config', 'kody/package.vite.config.ts'],
	{
		cwd: root,
		env: { ...process.env, KODY_BUILD: 'true' },
		stdout: 'inherit',
		stderr: 'inherit',
	},
)
if (build.exitCode !== 0) {
	throw new Error(`Kody package Vite build failed with exit code ${build.exitCode}.`)
}

type JsonObject = Record<string, unknown>

const sourcePackage = JSON.parse(
	await readFile(path.join(root, 'package.json'), 'utf8'),
) as {
	name: string
	exports: Record<string, string>
	kody: JsonObject & {
		app: JsonObject
		jobs: Record<string, JsonObject>
	}
}
const outputExports: Record<string, string> = {}
for (const entry of Object.keys(sourcePackage.exports)) {
	outputExports[entry] =
		entry === '.'
			? './app.js'
				: entry === './migrate'
					? './migrate.js'
					: entry === './data-import'
						? './data-import.js'
						: entry === './send-dry-run'
							? './send-dry-run.js'
						: entry === './scheduled-text'
							? './scheduled-text.js'
						: entry === './webhooks/twilio-sms'
							? './webhooks/twilio-sms.js'
							: entry === './config-set'
								? './config-set.js'
								: entry === './twilio-sms-smoke'
									? './twilio-sms-smoke.js'
								: sourcePackage.exports[entry]!
}
const packageManifest = {
	name: sourcePackage.name,
	type: 'module',
	exports: outputExports,
	kody: {
		...sourcePackage.kody,
		app: {
			...sourcePackage.kody.app,
			entry: './app.js',
			assets: { directory: './assets', immutable: ['assets'] },
		},
		jobs: {
			...sourcePackage.kody.jobs,
			'send-due-texts': {
				...sourcePackage.kody.jobs['send-due-texts'],
				entry: './jobs/send-due-texts.js',
			},
		},
	},
}

await cp(
	path.join(root, 'build-kody/client'),
	path.join(dist, 'assets'),
	{ recursive: true },
)
await cp(path.join(root, 'README.md'), path.join(dist, 'README.md'))
await cp(path.join(root, 'AGENTS.md'), path.join(dist, 'AGENTS.md'))
await mkdir(path.join(dist, 'jobs'), { recursive: true })
await writeFile(
	path.join(dist, 'jobs/send-due-texts.d.ts'),
	'declare function sendDueTexts(): Promise<{ submitted: number; failed: number }>\nexport default sendDueTexts\n',
)
await mkdir(dist, { recursive: true })
await writeFile(
	path.join(dist, 'package.json'),
	`${JSON.stringify(packageManifest, null, 2)}\n`,
)
await writeFile(
	path.join(dist, '.kodyignore'),
	'**/*.map\nassets/.vite/manifest.json\n',
)
console.log(`Built self-contained Kody package at ${dist}`)
