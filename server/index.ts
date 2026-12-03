import crypto from 'crypto'
import { spawn } from 'node:child_process'
import { ip as ipAddress } from 'address'
import chalk from 'chalk'
import closeWithGrace from 'close-with-grace'
import compression from 'compression'
import { execa } from 'execa'
import express from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import getPort, { portNumbers } from 'get-port'
import helmet from 'helmet'
import morgan from 'morgan'
import { migrateStorage } from '#app/utils/storage/migrate.server.ts'
import { loadMigrations } from '#app/utils/storage/load-migrations.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import { init as initEnv } from '#app/utils/env.server.ts'

initEnv()
await migrateStorage(sqliteStorage, await loadMigrations())

const MODE = process.env.NODE_ENV ?? 'development'
const IS_PROD = MODE === 'production'
const IS_DEV = MODE === 'development'
const ALLOW_INDEXING = process.env.ALLOW_INDEXING !== 'false'
const SENTRY_ENABLED = IS_PROD && process.env.SENTRY_DSN
const BUILD_PATH = '../build/server/index.js'

type ServerUrls = {
	localUrl: string
	lanUrl: string | null
}

type Hotkey = {
	key: string
	description: string
	color: (text: string) => string
	action: () => void | Promise<void>
	showInHelp: boolean
}

const getServerUrls = (port: number): ServerUrls => {
	const localUrl = `http://localhost:${port}`
	let lanUrl: string | null = null
	const localIp = ipAddress() ?? 'Unknown'
	if (/^10[.]|^172[.](1[6-9]|2[0-9]|3[0-1])[.]|^192[.]168[.]/.test(localIp)) {
		lanUrl = `http://${localIp}:${port}`
	}
	return { localUrl, lanUrl }
}

const formatServerUrls = ({ localUrl, lanUrl }: ServerUrls) =>
	`
${chalk.bold('Local:')}            ${chalk.cyan(localUrl)}
${lanUrl ? `${chalk.bold('On Your Network:')}  ${chalk.cyan(lanUrl)}` : ''}
${chalk.bold('Press Ctrl+C to stop')}
	`.trim()

const renderHotkeys = (hotkeys: Hotkey[]) =>
	hotkeys
		.filter((hotkey) => hotkey.showInHelp)
		.map(
			(hotkey) =>
				`${hotkey.color(chalk.bold(`[${hotkey.key}]`))} ${hotkey.description}`,
		)
		.join('\n')

const openInBrowser = async (url: string) => {
	const platform = process.platform
	if (platform === 'darwin') {
		await execa('open', [url])
		return
	}
	if (platform === 'win32') {
		await execa('cmd', ['/c', 'start', '', url])
		return
	}
	await execa('xdg-open', [url])
}

const copyToClipboard = async (text: string) => {
	const platform = process.platform
	if (platform === 'darwin') {
		await execa('pbcopy', { input: text })
		return
	}
	if (platform === 'win32') {
		await execa('cmd', ['/c', 'clip'], { input: text })
		return
	}

	const linuxCandidates: Array<{ command: string; args: string[] }> = [
		{ command: 'wl-copy', args: [] },
		{ command: 'xclip', args: ['-selection', 'clipboard'] },
		{ command: 'xsel', args: ['--clipboard', '--input'] },
	]
	let lastError: unknown = null
	for (const candidate of linuxCandidates) {
		try {
			await execa(candidate.command, candidate.args, { input: text })
			return
		} catch (error) {
			lastError = error
		}
	}
	throw lastError ?? new Error('No clipboard utility found')
}

const setupHotkeys = ({
	server,
	urls,
	printUrls,
}: {
	server: ReturnType<typeof app.listen>
	urls: ServerUrls
	printUrls: () => void
}) => {
	const isInteractive =
		Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
		process.env.TERM !== 'dumb' &&
		!process.env.CI
	if (!isInteractive) {
		return null
	}

	let isRestarting = false

	const stopServer = () =>
		new Promise<void>((resolve, reject) => {
			server.close((error) => (error ? reject(error) : resolve()))
		})

	const restartProcess = async () => {
		if (isRestarting) return
		isRestarting = true
		console.log(chalk.yellow('Restarting server...'))
		try {
			await stopServer()
		} catch (error) {
			console.error(chalk.red('Failed to close server cleanly.'))
			console.error(error)
		}
		cleanup()
		const args = process.argv.slice(1)
		const child = spawn(process.execPath, args, {
			stdio: 'inherit',
			env: process.env,
			cwd: process.cwd(),
		})
		child.once('error', (error) => {
			console.error(chalk.red('Failed to restart server.'))
			console.error(error)
			process.exit(1)
		})
		child.once('spawn', () => {
			process.exit(0)
		})
	}

	const quitProcess = () => {
		console.log(chalk.red('Shutting down...'))
		process.kill(process.pid, 'SIGTERM')
	}

	const hotkeys: Hotkey[] = []
	const printHotkeyHelp = () => {
		console.log(`\n${chalk.bold('Hotkeys')}`)
		console.log(renderHotkeys(hotkeys))
	}

	hotkeys.push(
		{
			key: 'o',
			description: 'Open app in browser',
			color: chalk.cyan,
			action: async () => {
				console.log(chalk.cyan(`Opening ${urls.localUrl}`))
				try {
					await openInBrowser(urls.localUrl)
				} catch (error) {
					console.error(chalk.red('Failed to open the browser.'))
					console.error(error)
				}
			},
			showInHelp: true,
		},
		{
			key: 'c',
			description: 'Copy local URL to clipboard',
			color: chalk.green,
			action: async () => {
				try {
					await copyToClipboard(urls.localUrl)
					console.log(chalk.green(`Copied ${urls.localUrl}`))
				} catch (error) {
					console.error(chalk.red('Failed to copy URL to clipboard.'))
					console.error(error)
				}
			},
			showInHelp: true,
		},
		{
			key: 'r',
			description: 'Restart app process',
			color: chalk.yellow,
			action: restartProcess,
			showInHelp: true,
		},
		{
			key: 'q',
			description: 'Quit server',
			color: chalk.red,
			action: quitProcess,
			showInHelp: true,
		},
		{
			key: 'l',
			description: 'Reprint server URLs',
			color: chalk.blue,
			action: printUrls,
			showInHelp: true,
		},
		{
			key: '?',
			description: 'Show hotkeys',
			color: chalk.magenta,
			action: printHotkeyHelp,
			showInHelp: true,
		},
	)

	const onKeypress = (input: Buffer) => {
		const rawKeys = input.toString('utf8')
		for (const rawKey of rawKeys) {
			if (rawKey === '\u0003') {
				process.kill(process.pid, 'SIGINT')
				continue
			}
			if (rawKey === '\r' || rawKey === '\n') {
				process.stdout.write('\n')
				continue
			}
			const normalizedKey = rawKey.toLowerCase()
			const hotkey = hotkeys.find((entry) => entry.key === normalizedKey)
			if (hotkey) {
				void hotkey.action()
			}
		}
	}

	const cleanup = () => {
		process.stdin.off('data', onKeypress)
		if (process.stdin.isTTY && process.stdin.setRawMode) {
			process.stdin.setRawMode(false)
		}
	}

	if (process.stdin.setRawMode) {
		process.stdin.setRawMode(true)
	}
	process.stdin.resume()
	process.stdin.on('data', onKeypress)

	return { cleanup, hotkeys }
}

if (SENTRY_ENABLED) {
	void import('./utils/monitoring.ts').then(({ init }) => init())
}

const app = express()

const getHost = (req: { get: (key: string) => string | undefined }) =>
	req.get('X-Forwarded-Host') ?? req.get('host') ?? ''

// fly is our proxy
app.set('trust proxy', true)

// The apex domain also points at this app, but sessions are cookie-scoped
// per host and search engines should see one origin, so send it to www.
const APEX_HOST = 'gratitext.app'
const CANONICAL_HOST = `www.${APEX_HOST}`

// ensure HTTPS and the canonical host (X-Forwarded-Proto comes from Fly)
app.use((req, res, next) => {
	const proto = req.get('X-Forwarded-Proto')
	const host = getHost(req)
	if (host === APEX_HOST) {
		res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`)
		return
	}
	if (proto === 'http') {
		res.set('X-Forwarded-Proto', 'https')
		res.redirect(`https://${host}${req.originalUrl}`)
		return
	}
	next()
})

// no ending slashes for SEO reasons
// https://github.com/epicweb-dev/epic-stack/discussions/108
app.get(/.*/, (req, res, next) => {
	if (req.path.endsWith('/') && req.path.length > 1) {
		const query = req.url.slice(req.path.length)
		const safepath = req.path.slice(0, -1).replace(/\/+/g, '/')
		res.redirect(302, safepath + query)
	} else {
		next()
	}
})

app.use(compression())

// http://expressjs.com/en/advanced/best-practice-security.html#at-a-minimum-disable-x-powered-by-header
app.disable('x-powered-by')

if (!IS_DEV) {
	app.get(/^\/(?:img|favicons)\/.*/, (_req, res) => {
		// if we made it past the express.static for these, then we're missing something.
		// So we'll just send a 404 and won't bother calling other middleware.
		return res.status(404).send('Not found')
	})
}

morgan.token('url', (req) => decodeURIComponent(req.url ?? ''))
app.use(
	morgan('tiny', {
		skip: (req, res) =>
			res.statusCode === 200 &&
			(req.url?.startsWith('/resources/note-images') ||
				req.url?.startsWith('/resources/user-images') ||
				req.url?.startsWith('/resources/healthcheck')),
	}),
)

app.use((_, res, next) => {
	res.locals.cspNonce = crypto.randomBytes(16).toString('hex')
	next()
})

app.use(
	helmet({
		xPoweredBy: false,
		referrerPolicy: { policy: 'same-origin' },
		crossOriginEmbedderPolicy: false,
		contentSecurityPolicy: {
			// NOTE: Remove reportOnly when you're ready to enforce this CSP
			reportOnly: true,
			directives: {
				'connect-src': [
					MODE === 'development' ? 'ws:' : null,
					process.env.SENTRY_DSN ? '*.sentry.io' : null,
					"'self'",
				].filter(Boolean),
				'font-src': ["'self'"],
				'frame-src': ["'self'"],
				'img-src': ["'self'", 'data:'],
				'script-src': [
					IS_DEV ? "'unsafe-eval'" : null,
					"'strict-dynamic'",
					"'self'",
					// @ts-expect-error
					(_, res) => `'nonce-${res.locals.cspNonce}'`,
				].filter(Boolean),
				'script-src-attr': [
					// @ts-expect-error
					(_, res) => `'nonce-${res.locals.cspNonce}'`,
				],
				'upgrade-insecure-requests': null,
			},
		},
	}),
)

// When running tests or running in development, we want to effectively disable
// rate limiting because playwright tests are very fast and we don't want to
// have to wait for the rate limit to reset between tests.
const maxMultiple =
	!IS_PROD || process.env.PLAYWRIGHT_TEST_BASE_URL ? 10_000 : 1
const rateLimitDefault = {
	windowMs: 60 * 1000,
	max: 500 * maxMultiple,
	standardHeaders: true,
	legacyHeaders: false,
	validate: { trustProxy: false },
	// Malicious users can spoof their IP address which means we should not deault
	// to trusting req.ip when hosted on Fly.io. However, users cannot spoof Fly-Client-Ip.
	// When sitting behind a CDN such as cloudflare, replace fly-client-ip with the CDN
	// specific header such as cf-connecting-ip
	keyGenerator: (req: express.Request) => {
		const clientIp: string =
			req.get('fly-client-ip') ??
			req.ip ??
			req.socket.remoteAddress ??
			'0.0.0.0'
		return ipKeyGenerator(clientIp)
	},
}

const strongestRateLimit = rateLimit({
	...rateLimitDefault,
	windowMs: 60 * 1000,
	max: 7 * maxMultiple,
})

const strongRateLimit = rateLimit({
	...rateLimitDefault,
	windowMs: 60 * 1000,
	max: 20 * maxMultiple,
})

const generalRateLimit = rateLimit(rateLimitDefault)
app.use((req, res, next) => {
	const strongPaths = [
		'/login',
		'/signup',
		'/verify',
		'/admin',
		'/onboarding',
		'/reset-password',
		'/settings/profile',
		'/resources/login',
		'/resources/verify',
	]
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		if (strongPaths.some((p) => req.path.includes(p))) {
			return strongestRateLimit(req, res, next)
		}
		return strongRateLimit(req, res, next)
	}

	// the verify route is a special case because it's a GET route that
	// can have a token in the query string
	if (req.path.includes('/verify')) {
		return strongestRateLimit(req, res, next)
	}

	return generalRateLimit(req, res, next)
})

if (!ALLOW_INDEXING) {
	app.use((_, res, next) => {
		res.set('X-Robots-Tag', 'noindex, nofollow')
		next()
	})
}

if (IS_DEV) {
	console.log('Starting development server')
	const viteDevServer = await import('vite').then((vite) =>
		vite.createServer({
			server: { middlewareMode: true },
			// We tell Vite we are running a custom app instead of
			// the SPA default so it doesn't run HTML middleware
			appType: 'custom',
		}),
	)
	app.use(viteDevServer.middlewares)
	app.use(async (req, res, next) => {
		try {
			const source = await viteDevServer.ssrLoadModule('./server/app.ts')
			return await source.app(req, res, next)
		} catch (error) {
			if (typeof error === 'object' && error instanceof Error) {
				viteDevServer.ssrFixStacktrace(error)
			}
			next(error)
		}
	})
} else {
	console.log('Starting production server')
	// React Router fingerprints its assets so we can cache forever.
	app.use(
		'/assets',
		express.static('build/client/assets', {
			immutable: true,
			maxAge: '1y',
			fallthrough: false,
		}),
	)
	// Everything else (like favicon.ico) is cached for an hour. You may want to be
	// more aggressive with this caching.
	app.use(express.static('build/client', { maxAge: '1h' }))
	const buildModule = await import(BUILD_PATH)
	app.use(buildModule.app)
}

const desiredPort = Number(process.env.PORT || 3000)
const portToUse = await getPort({
	port: portNumbers(desiredPort, desiredPort + 100),
})
const portAvailable = desiredPort === portToUse
if (!portAvailable && !IS_DEV) {
	console.log(`⚠️ Port ${desiredPort} is not available.`)
	process.exit(1)
}

let cleanupHotkeys: (() => void) | null = null
const server = app.listen(portToUse, () => {
	if (!portAvailable) {
		console.warn(
			chalk.yellow(
				`⚠️  Port ${desiredPort} is not available, using ${portToUse} instead.`,
			),
		)
	}
	console.log(`🚀  We have liftoff!`)
	const urls = getServerUrls(portToUse)
	const printUrls = () => console.log(formatServerUrls(urls))
	printUrls()
	const hotkeySetup = setupHotkeys({ server, urls, printUrls })
	if (hotkeySetup) {
		cleanupHotkeys = hotkeySetup.cleanup
		console.log(
			`\n${chalk.bold('Hotkeys')}\n${renderHotkeys(hotkeySetup.hotkeys)}`,
		)
	}
})

closeWithGrace(async () => {
	cleanupHotkeys?.()
	await new Promise((resolve, reject) => {
		server.close((e) => (e ? reject(e) : resolve('ok')))
	})
})
