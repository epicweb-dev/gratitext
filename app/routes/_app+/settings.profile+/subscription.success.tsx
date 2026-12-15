import { invariantResponse } from '@epic-web/invariant'
import { redirect, type LoaderFunctionArgs } from 'react-router'
import { requireUserId } from '#app/utils/auth.server.js'
import { db } from '#app/utils/db.server.js'
import { refreshScheduledTextsForUser } from '#app/utils/refresh-scheduled-texts.server.ts'
import { getCustomerIdFromSession } from '#app/utils/stripe.server.ts'

export async function loader({ request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const url = new URL(request.url)
	const sessionId =
		// just bring a smile to people's faces
		url.searchParams.get('awesome_person_id') ??
		// but if I ever decide to stop being cute...
		url.searchParams.get('session_id')

	invariantResponse(sessionId, 'Invalid session', { status: 400 })

	const user = await db
		.selectFrom('User')
		.select('phoneNumber')
		.where('id', '=', userId)
		.executeTakeFirstOrThrow()
	const customerId = await getCustomerIdFromSession(sessionId, {
		userId,
		phoneNumber: user.phoneNumber,
	})
	await db
		.updateTable('User')
		.set({ stripeId: customerId, updatedAt: new Date() })
		.where('id', '=', userId)
		.execute()
	await refreshScheduledTextsForUser(userId)

	return redirect('/settings/profile/subscription')
}

export default function Success() {
	throw new Error('You should have been redirected. Something went wrong...')
}
