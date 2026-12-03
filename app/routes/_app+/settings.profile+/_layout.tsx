import { invariantResponse } from '@epic-web/invariant'
import {
	data as json,
	type LoaderFunctionArgs,
	Outlet,
	useLoaderData,
} from 'react-router'
import { requireUserId } from '#app/utils/auth.server.ts'
import { db } from '#app/utils/db.server.ts'
import { type SEOHandle } from '#app/utils/seo.server.ts'
import { twoFAVerificationType } from './two-factor.tsx'

/** Settings sit on the beige tint on phones and plain white on desktop. */
export const handle: SEOHandle & { pageTint: 'hero' } = {
	getSitemapEntries: () => null,
	pageTint: 'hero',
}

export async function loader({ request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const [user, activeSessions] = await Promise.all([
		db
			.selectFrom('User')
			.select(['id', 'name', 'username', 'phoneNumber'])
			.where('id', '=', userId)
			.executeTakeFirst(),
		db
			.selectFrom('Session')
			.select((eb) => eb.fn.countAll<number>().as('count'))
			.where('userId', '=', userId)
			.where('expirationDate', '>', new Date())
			.executeTakeFirstOrThrow(),
	])
	invariantResponse(user, 'User not found', { status: 404 })

	const twoFactorVerification = await db
		.selectFrom('Verification')
		.select('id')
		.where('target', '=', userId)
		.where('type', '=', twoFAVerificationType)
		.executeTakeFirst()

	return json({
		user: {
			id: user.id,
			name: user.name,
			username: user.username,
			phoneNumber: user.phoneNumber,
			otherSessionsCount: Math.max(Number(activeSessions.count) - 1, 0),
		},
		isTwoFactorEnabled: Boolean(twoFactorVerification),
	})
}

export type SettingsOutletContext = Awaited<ReturnType<typeof loader>>['data']

export default function SettingsLayout() {
	const data = useLoaderData<typeof loader>()
	return (
		<main className="flex flex-1 flex-col">
			<Outlet context={data satisfies SettingsOutletContext} />
		</main>
	)
}
