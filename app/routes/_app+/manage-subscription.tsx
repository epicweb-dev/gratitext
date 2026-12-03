import { redirect, type LoaderFunctionArgs } from 'react-router'
import { requireUserId } from '#app/utils/auth.server.js'
import { db } from '#app/utils/db.server.js'
import { getDomainUrl } from '#app/utils/misc.js'
import { createCustomerPortalSession } from '#app/utils/stripe.server.js'

export async function loader({ request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const user = await db
		.selectFrom('User')
		.select('stripeId')
		.where('id', '=', userId)
		.executeTakeFirstOrThrow()
	if (!user.stripeId) {
		return redirect('/settings/profile/subscription')
	}
	const session = await createCustomerPortalSession(user.stripeId, {
		returnUrl: getDomainUrl(request) + '/settings/profile/subscription',
	})
	return redirect(session.url)
}
