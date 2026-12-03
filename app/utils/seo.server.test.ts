import { expect, test } from 'bun:test'
import {
	generateRobotsTxt,
	generateSitemap,
	type SitemapRoutes,
} from './seo.server.ts'

const siteUrl = 'http://gratitext--kentcdodds.kody.run'
const request = new Request(`${siteUrl}/sitemap.xml`)

const routes = {
	root: {
		id: 'root',
		path: '',
		module: { default() {} },
	},
	'routes/$': {
		id: 'routes/$',
		path: '*',
		parentId: 'root',
		module: { default() {} },
	},
	'routes/_app+/_layout': {
		id: 'routes/_app+/_layout',
		parentId: 'root',
		module: { default() {} },
	},
	'routes/_app+/_auth+/forgot-password': {
		id: 'routes/_app+/_auth+/forgot-password',
		path: 'forgot-password',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_auth+/login': {
		id: 'routes/_app+/_auth+/login',
		path: 'login',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_auth+/logout': {
		id: 'routes/_app+/_auth+/logout',
		path: 'logout',
		parentId: 'routes/_app+/_layout',
		module: {},
	},
	'routes/_app+/_auth+/onboarding': {
		id: 'routes/_app+/_auth+/onboarding',
		path: 'onboarding',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_auth+/reset-password': {
		id: 'routes/_app+/_auth+/reset-password',
		path: 'reset-password',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_auth+/signup': {
		id: 'routes/_app+/_auth+/signup',
		path: 'signup',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_auth+/verify': {
		id: 'routes/_app+/_auth+/verify',
		path: 'verify',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_marketing+/about': {
		id: 'routes/_app+/_marketing+/about',
		path: 'about',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_marketing+/index': {
		id: 'routes/_app+/_marketing+/index',
		index: true,
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_marketing+/privacy': {
		id: 'routes/_app+/_marketing+/privacy',
		path: 'privacy',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_marketing+/support': {
		id: 'routes/_app+/_marketing+/support',
		path: 'support',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/_marketing+/tos': {
		id: 'routes/_app+/_marketing+/tos',
		path: 'tos',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/admin+/cache': {
		id: 'routes/_app+/admin+/cache',
		path: 'admin/cache',
		parentId: 'routes/_app+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/admin+/source': {
		id: 'routes/_app+/admin+/source',
		path: 'admin/source',
		parentId: 'routes/_app+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/manage-subscription': {
		id: 'routes/_app+/manage-subscription',
		path: 'manage-subscription',
		parentId: 'routes/_app+/_layout',
		module: {},
	},
	'routes/_app+/recipients+/_layout': {
		id: 'routes/_app+/recipients+/_layout',
		path: 'recipients',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/recipients+/index': {
		id: 'routes/_app+/recipients+/index',
		index: true,
		parentId: 'routes/_app+/recipients+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/recipients+/new': {
		id: 'routes/_app+/recipients+/new',
		path: 'new',
		parentId: 'routes/_app+/recipients+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/settings.profile+/_layout': {
		id: 'routes/_app+/settings.profile+/_layout',
		path: 'settings/profile',
		parentId: 'routes/_app+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/settings.profile+/subscription': {
		id: 'routes/_app+/settings.profile+/subscription',
		path: 'subscription',
		parentId: 'routes/_app+/settings.profile+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_app+/settings.profile+/subscription.success': {
		id: 'routes/_app+/settings.profile+/subscription.success',
		path: 'success',
		parentId: 'routes/_app+/settings.profile+/subscription',
		module: { default() {} },
	},
	'routes/_app+/users+/$username': {
		id: 'routes/_app+/users+/$username',
		path: 'users/:username',
		parentId: 'routes/_app+/_layout',
		module: { default() {} },
	},
	'routes/_app+/users+/index': {
		id: 'routes/_app+/users+/index',
		path: 'users',
		index: true,
		parentId: 'routes/_app+/_layout',
		module: { default() {}, handle: { getSitemapEntries: () => null } },
	},
	'routes/_seo+/robots[.]txt': {
		id: 'routes/_seo+/robots[.]txt',
		path: 'robots.txt',
		parentId: 'root',
		module: {},
	},
	'routes/_seo+/sitemap[.]xml': {
		id: 'routes/_seo+/sitemap[.]xml',
		path: 'sitemap.xml',
		parentId: 'root',
		module: {},
	},
	'routes/resources+/healthcheck': {
		id: 'routes/resources+/healthcheck',
		path: 'resources/healthcheck',
		parentId: 'root',
		module: {},
	},
} as unknown as SitemapRoutes

test('robots output remains unchanged', async () => {
	const policies = [{ type: 'sitemap' as const, value: `${siteUrl}/sitemap.xml` }]
	const current = await generateRobotsTxt(policies)
	const text = await current.text()
	expect(current.headers.get('content-type')).toBe('text/plain')
	expect(current.headers.get('content-length')).toBe(
		String(new TextEncoder().encode(text).byteLength),
	)
	expect(text).toMatchSnapshot()
})

test('sitemap output remains unchanged', async () => {
	const options = {
		siteUrl,
		headers: { 'Cache-Control': 'public, max-age=300' },
	}
	const current = await generateSitemap(request, routes, options)
	const text = await current.text()
	expect(current.headers.get('content-type')).toBe('application/xml')
	expect(current.headers.get('cache-control')).toBe('public, max-age=300')
	expect(current.headers.get('content-length')).toBe(
		String(new TextEncoder().encode(text).byteLength),
	)
	expect(text).toMatchSnapshot()
})
