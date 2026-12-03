import { data as json, type LoaderFunctionArgs, useLoaderData } from 'react-router'
import { Spacer } from '#app/components/spacer.tsx'
import { db } from '#app/utils/db.server.ts'
import { requireUserWithRole } from '#app/utils/permissions.server.ts'
import { type SEOHandle } from '#app/utils/seo.server.ts'

export const handle: SEOHandle = {
	getSitemapEntries: () => null,
}

export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserWithRole(request, 'admin')
	const cutoff = new Date(Date.now() - 10 * 60 * 1000)
	const claims = await db
		.selectFrom('SendClaim')
		.select(['key', 'kind', 'recipientId', 'claimedAt'])
		.where('status', '=', 'pending')
		.where('claimedAt', '<', cutoff)
		.orderBy('claimedAt', 'asc')
		.limit(100)
		.execute()
	const now = Date.now()

	return json({
		claims: claims.map((claim) => ({
			...claim,
			claimedAt: claim.claimedAt.toISOString(),
			ageMs: now - claim.claimedAt.getTime(),
		})),
	})
}

export default function SendClaimsAdminRoute() {
	const { claims } = useLoaderData<typeof loader>()

	return (
		<div className="container">
			<h1 className="text-h1">Pending SMS Send Claims</h1>
			<p>Claims remain pending when Twilio results are ambiguous.</p>
			<Spacer size="2xs" />
			{claims.length ? (
				<div className="overflow-x-auto">
					<table className="w-full text-left">
						<thead>
							<tr>
								<th>Key</th>
								<th>Kind</th>
								<th>Recipient ID</th>
								<th>Claimed At</th>
								<th>Age</th>
							</tr>
						</thead>
						<tbody>
							{claims.map((claim) => (
								<tr key={claim.key}>
									<td className="font-mono">{claim.key}</td>
									<td>{claim.kind}</td>
									<td className="font-mono">{claim.recipientId}</td>
									<td>{claim.claimedAt}</td>
									<td>{Math.floor(claim.ageMs / 60_000)} minutes</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p>No pending claims older than 10 minutes.</p>
			)}
		</div>
	)
}
