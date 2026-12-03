import { type RouteConfig } from '@react-router/dev/routes'
import { remixRoutesOptionAdapter } from '@react-router/remix-routes-option-adapter'
import { flatRoutes } from 'remix-flat-routes'

export default remixRoutesOptionAdapter((defineRoutes) => {
	const ignoredRouteFiles = [
		'.*',
		'**/*.css',
		'**/*.test.{js,jsx,ts,tsx}',
		'**/__*.*',
		'**/*.server.*',
		'**/*.client.*',
		...(process.env.KODY_BUILD ? ['**/admin+/cache_.sqlite*'] : []),
	]
	return flatRoutes('routes', defineRoutes, { ignoredRouteFiles })
}) satisfies RouteConfig
