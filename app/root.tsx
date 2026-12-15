import {
	data as json,
	type HeadersFunction,
	Links,
	type LinksFunction,
	type LoaderFunctionArgs,
	Meta,
	type MetaFunction,
	Outlet,
	Scripts,
	ScrollRestoration,
	useLoaderData,
} from 'react-router'
import poppinsLatin from '@fontsource/poppins/files/poppins-latin-400-normal.woff2?url'
import frauncesLatin from '@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2?url'
import { GeneralErrorBoundary } from './components/error-boundary.tsx'
import { EpicProgress } from './components/progress-bar.tsx'
import { useToast } from './components/toaster.tsx'
import { href as iconsHref } from './components/ui/icon.tsx'
import { EpicToaster } from './components/ui/sonner.tsx'
import { TooltipProvider } from './components/ui/tooltip.tsx'
import { useTheme } from './routes/resources+/theme-switch.tsx'
import tailwindStyleSheetUrl from './styles/tailwind.css?url'
import { getUserId, logout } from './utils/auth.server.ts'
import { ClientHintCheck, getHints } from './utils/client-hints.tsx'
import { db } from './utils/db.server.ts'
import { getEnv } from './utils/env.server.ts'
import { combineHeaders, getDomainUrl } from './utils/misc.tsx'
import { useNonce } from './utils/nonce-provider.ts'
import { getTheme, type Theme } from './utils/theme.server.ts'
import { makeTimings, time } from './utils/timing.server.ts'
import { getToast } from './utils/toast.server.ts'
import { publicUrl } from '#app/utils/public-url.ts'
import {
	revalidateAppShell,
	useRecipientCacheScope,
} from './utils/recipient-cache.ts'

export const shouldRevalidate = revalidateAppShell

export const links: LinksFunction = () => {
	return [
		// Preload svg sprite as a resource to avoid render blocking
		{ rel: 'preload', href: iconsHref, as: 'image' },
		{
			rel: 'preload',
			href: poppinsLatin,
			as: 'font',
			type: 'font/woff2',
			crossOrigin: 'anonymous' as const,
		},
		{
			rel: 'preload',
			href: frauncesLatin,
			as: 'font',
			type: 'font/woff2',
			crossOrigin: 'anonymous' as const,
		},
		{ rel: 'mask-icon', href: publicUrl('/favicons/mask-icon.svg') },
		{
			rel: 'alternate icon',
			type: 'image/png',
			href: publicUrl('/favicons/favicon-32x32.png'),
		},
		{
			rel: 'apple-touch-icon',
			href: publicUrl('/favicons/apple-touch-icon.png'),
		},
		{
			rel: 'manifest',
			href: publicUrl('/site.webmanifest'),
			crossOrigin: 'use-credentials',
		} as const, // necessary to make typescript happy
		{
			rel: 'icon',
			type: 'image/svg+xml',
			href: publicUrl('/favicons/favicon.svg'),
		},
		{ rel: 'stylesheet', href: tailwindStyleSheetUrl },
	].filter(Boolean)
}

export const meta: MetaFunction<typeof loader> = ({ data }) => {
	return [
		{ title: data ? 'GratiText' : 'Error | GratiText' },
		{
			name: 'description',
			content:
				'GratiText helps you send thoughtful, personal gratitude texts to the people you love on a schedule you choose.',
		},
	]
}

export async function loader({ request }: LoaderFunctionArgs) {
	const timings = makeTimings('root loader')
	const userId = await time(() => getUserId(request), {
		timings,
		type: 'getUserId',
		desc: 'getUserId in root',
	})

	const user = userId
		? await time(
				async () => {
					const [user, rolePermissions] = await Promise.all([
						db
							.selectFrom('User')
							.select(['id', 'name', 'username', 'stripeId'])
							.where('id', '=', userId)
							.executeTakeFirstOrThrow(),
						db
							.selectFrom('Role')
							.innerJoin('_RoleToUser', '_RoleToUser.A', 'Role.id')
							.leftJoin('_PermissionToRole', '_PermissionToRole.B', 'Role.id')
							.leftJoin('Permission', 'Permission.id', '_PermissionToRole.A')
							.select([
								'Role.id as roleId',
								'Role.name as roleName',
								'Permission.action as action',
								'Permission.entity as entity',
								'Permission.access as access',
							])
							.where('_RoleToUser.B', '=', userId)
							.execute(),
					])
					const roles = new Map<
						string,
						{
							name: string
							permissions: Array<{
								action: string
								entity: string
								access: string
							}>
						}
					>()
					for (const row of rolePermissions) {
						const role = roles.get(row.roleId) ?? {
							name: row.roleName,
							permissions: [],
						}
						if (row.action && row.entity && row.access) {
							role.permissions.push({
								action: row.action,
								entity: row.entity,
								access: row.access,
							})
						}
						roles.set(row.roleId, role)
					}
					return { ...user, roles: [...roles.values()] }
				},
				{ timings, type: 'find user', desc: 'find user in root' },
			)
		: null
	if (userId && !user) {
		console.info('something weird happened')
		// something weird happened... The user is authenticated but we can't find
		// them in the database. Maybe they were deleted? Let's log them out.
		await logout({ request, redirectTo: '/' })
	}
	const { toast, headers: toastHeaders } = await getToast(request)

	return json(
		{
			user,
			requestInfo: {
				hints: getHints(request),
				origin: getDomainUrl(request),
				path: new URL(request.url).pathname,
				userPrefs: {
					theme: getTheme(request),
				},
			},
			ENV: getEnv(),
			toast,
		},
		{
			headers: combineHeaders(
				{ 'Server-Timing': timings.toString() },
				toastHeaders,
			),
		},
	)
}

export const headers: HeadersFunction = ({ loaderHeaders }) => {
	const headers = {
		'Server-Timing': loaderHeaders.get('Server-Timing') ?? '',
	}
	return headers
}

function Document({
	children,
	nonce,
	theme = 'light',
	env = {},
	allowIndexing = true,
}: {
	children: React.ReactNode
	nonce: string
	theme?: Theme
	env?: Record<string, string | undefined>
	allowIndexing?: boolean
}) {
	return (
		<html lang="en" className={`${theme} h-full overflow-x-hidden`}>
			<head>
				<ClientHintCheck nonce={nonce} cookiePrefix={env.COOKIE_PREFIX} />
				<Meta />
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width,initial-scale=1" />
				{allowIndexing ? null : (
					<meta name="robots" content="noindex, nofollow" />
				)}
				<Links />
			</head>
			<body className="bg-background text-foreground">
				{children}
				<script
					nonce={nonce}
					dangerouslySetInnerHTML={{
						__html: `window.ENV = ${JSON.stringify(env)}`,
					}}
				/>
				<ScrollRestoration nonce={nonce} />
				<Scripts nonce={nonce} />
			</body>
		</html>
	)
}

function App() {
	const data = useLoaderData<typeof loader>()
	const nonce = useNonce()
	const theme = useTheme()
	const allowIndexing = data.ENV.ALLOW_INDEXING !== 'false'
	useRecipientCacheScope(data.user?.id, data.requestInfo.hints.timeZone ?? '')
	useToast(data.toast)

	return (
		<Document
			nonce={nonce}
			theme={theme}
			allowIndexing={allowIndexing}
			env={data.ENV}
		>
			<Outlet />
			<EpicToaster closeButton position="top-center" theme={theme} />
			<EpicProgress />
		</Document>
	)
}

function AppWithProviders() {
	return (
		<TooltipProvider>
			<App />
		</TooltipProvider>
	)
}

export default AppWithProviders

export function ErrorBoundary() {
	// the nonce doesn't rely on the loader so we can access that
	const nonce = useNonce()

	// NOTE: you cannot use useLoaderData in an ErrorBoundary because the loader
	// likely failed to run so we have to do the best we can.
	// We could probably do better than this (it's possible the loader did run).
	// This would require a change in React Router.

	// Just make sure your root route never errors out and you'll always be able
	// to give the user a better UX.

	return (
		<Document nonce={nonce}>
			<GeneralErrorBoundary />
		</Document>
	)
}
