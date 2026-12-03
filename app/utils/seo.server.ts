import  { type ServerBuild } from 'react-router'

export type SitemapEntry = {
	route: string
	lastmod?: string
	changefreq?:
		| 'always'
		| 'hourly'
		| 'daily'
		| 'weekly'
		| 'monthly'
		| 'yearly'
		| 'never'
	priority?: 0 | 0.1 | 0.2 | 0.3 | 0.4 | 0.5 | 0.6 | 0.7 | 0.8 | 0.9 | 1
}

export type SEOHandle = {
	getSitemapEntries?: (
		request: Request,
	) =>
		| Promise<Array<SitemapEntry | null> | null>
		| Array<SitemapEntry | null>
		| null
}

export type SitemapRoutes = ServerBuild['routes']

export type RobotsPolicy = {
	type: 'allow' | 'disallow' | 'sitemap' | 'crawlDelay' | 'userAgent'
	value: string
}

type RobotsConfig = {
	appendOnDefaultPolicies?: boolean
	headers?: HeadersInit
}

type SitemapOptions = {
	siteUrl: string
	headers?: HeadersInit
}

const defaultPolicies: RobotsPolicy[] = [
	{ type: 'userAgent', value: '*' },
	{ type: 'allow', value: '/' },
]

const robotsPolicyLabels: Record<RobotsPolicy['type'], string> = {
	userAgent: 'User-agent',
	allow: 'Allow',
	disallow: 'Disallow',
	sitemap: 'Sitemap',
	crawlDelay: 'Crawl-delay',
}

export async function generateRobotsTxt(
	policies: RobotsPolicy[] = [],
	{ appendOnDefaultPolicies = true, headers }: RobotsConfig = {},
) {
	const policiesToUse = appendOnDefaultPolicies
		? [...defaultPolicies, ...policies]
		: policies
	const robotText = policiesToUse.reduce((text, policy) => {
		return `${text}${robotsPolicyLabels[policy.type]}: ${policy.value}\n`
	}, '')
	const bytes = new TextEncoder().encode(robotText).byteLength

	return new Response(robotText, {
		headers: {
			...headers,
			'Content-Type': 'text/plain',
			'Content-Length': String(bytes),
		},
	})
}

export async function generateSitemap(
	request: Request,
	routes: SitemapRoutes,
	{ siteUrl, headers }: SitemapOptions,
) {
	const sitemapEntries = await getSitemapEntries(request, routes)
	const sitemap = `
  <?xml version="1.0" encoding="UTF-8"?>
  <urlset
    xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9 http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd"
  >
    ${sitemapEntries.map((entry) => renderSitemapEntry(siteUrl, entry)).join('')}
  </urlset>
    `.trim()
	const bytes = new TextEncoder().encode(sitemap).byteLength

	return new Response(sitemap, {
		headers: {
			...headers,
			'Content-Type': 'application/xml',
			'Content-Length': String(bytes),
		},
	})
}

async function getSitemapEntries(
	request: Request,
	routes: SitemapRoutes,
): Promise<Array<SitemapEntry>> {
	const rawResults = await Promise.all(
		Object.entries(routes).map(async ([id]) => {
			if (id === 'root') return

			const route = routes[id]
			if (!route) return

			const routeModule = route.module
			const handle = routeModule.handle as SEOHandle | undefined
			if (handle?.getSitemapEntries) {
				return handle.getSitemapEntries(request)
			}

			if (!('default' in routeModule)) return

			let path: string
			if (route.path) {
				path = removeTrailingSlash(route.path)
			} else if (route.index) {
				path = ''
			} else {
				return
			}

			let parentId = route.parentId
			let parent = parentId ? routes[parentId] : null
			while (parent) {
				const parentPath = parent.path
					? removeTrailingSlash(parent.path)
					: ''
				path = `${parentPath}/${path}`
				parentId = parent.parentId
				parent = parentId ? routes[parentId] : null
			}

			if (path.includes(':')) return
			return { route: removeTrailingSlash(path) }
		}),
	)

	const rawEntries = rawResults.flatMap((result) => {
		if (Array.isArray(result)) return result
		return result ? [result] : []
	})
	const sitemapEntries: Array<SitemapEntry> = []
	for (const entry of rawEntries) {
		if (!entry) continue
		const existingEntry = sitemapEntries.find((item) => item.route === entry.route)
		if (existingEntry) {
			if (!areSitemapEntriesEqual(existingEntry, entry)) {
				console.warn(
					`Duplicate route for ${entry.route} with different sitemap data`,
					{ entry, existingEntryForRoute: existingEntry },
				)
			}
		} else {
			sitemapEntries.push(entry)
		}
	}

	return sitemapEntries
}

function renderSitemapEntry(siteUrl: string, entry: SitemapEntry) {
	const { route, lastmod, changefreq, priority = 0.7 } = entry
	return `
  <url>
    <loc>${siteUrl}${route}</loc>
    ${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}
    ${changefreq ? `<changefreq>${changefreq}</changefreq>` : ''}
    ${typeof priority === 'number' ? `<priority>${priority}</priority>` : ''}
  </url>
    `.trim()
}

function areSitemapEntriesEqual(a: SitemapEntry, b: SitemapEntry) {
	return (
		a.route === b.route &&
		a.lastmod === b.lastmod &&
		a.changefreq === b.changefreq &&
		a.priority === b.priority
	)
}

function removeTrailingSlash(value: string) {
	return value.endsWith('/') ? value.slice(0, -1) : value
}
