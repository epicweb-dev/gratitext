import {
	data as json,
	redirect,
	type LoaderFunctionArgs,
	Link,
	useLoaderData,
} from 'react-router'
import { z } from 'zod'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import { ErrorList } from '#app/components/forms.tsx'
import { SearchBar } from '#app/components/search-bar.tsx'
import { db } from '#app/utils/db.server.ts'
import { cn, useDelayedIsPending } from '#app/utils/misc.tsx'
import { requireUserWithRole } from '#app/utils/permissions.server.js'
import { type SEOHandle } from '#app/utils/seo.server.ts'

export const handle: SEOHandle = {
	getSitemapEntries: () => null,
}

const UserSearchResultSchema = z.object({
	id: z.string(),
	username: z.string(),
	name: z.string().nullable(),
})

const UserSearchResultsSchema = z.array(UserSearchResultSchema)

export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserWithRole(request, 'admin')

	const searchTerm = new URL(request.url).searchParams.get('search')
	if (searchTerm === '') {
		return redirect('/users')
	}

	const like = `%${searchTerm ?? ''}%`
	const rawUsers = await db
		.selectFrom('User')
		.select(['id', 'username', 'name'])
		.where((eb) =>
			eb.or([
				eb('username', 'like', like),
				eb('name', 'like', like),
			]),
		)
		.limit(50)
		.execute()
	// TODO: add ordering and pagination

	const result = UserSearchResultsSchema.safeParse(rawUsers)
	if (!result.success) {
		return json({ status: 'error', error: result.error.message } as const, {
			status: 400,
		})
	}
	return json({ status: 'idle', users: result.data } as const)
}

export default function UsersRoute() {
	const data = useLoaderData<typeof loader>()
	const isPending = useDelayedIsPending({
		formMethod: 'GET',
		formAction: '/users',
	})

	if (data.status === 'error') {
		console.error(data.error)
	}

	return (
		<div className="container flex flex-col items-center gap-6 pt-10 pb-20">
			<h1 className="text-foreground font-serif text-3xl font-semibold sm:text-4xl">
				GratiText Users
			</h1>
			<div className="w-full max-w-[700px]">
				<SearchBar status={data.status} autoFocus autoSubmit />
			</div>
			<main className="w-full">
				{data.status === 'idle' ? (
					data.users.length ? (
						<ul
							className={cn(
								'flex w-full flex-wrap items-center justify-center gap-4 delay-200',
								{ 'opacity-50': isPending },
							)}
						>
							{data.users.map((user) => (
								<li key={user.id}>
									<Link
										to={user.username}
										className="border-border bg-card hover:bg-muted flex h-32 w-44 flex-col items-center justify-center gap-1 rounded-[24px] border px-5 py-3 shadow-sm transition-colors"
									>
										{user.name ? (
											<span className="text-foreground w-full overflow-hidden text-center font-semibold text-ellipsis whitespace-nowrap">
												{user.name}
											</span>
										) : null}
										<span className="text-muted-foreground w-full overflow-hidden text-center text-sm text-ellipsis">
											@{user.username}
										</span>
									</Link>
								</li>
							))}
						</ul>
					) : (
						<p>No users found</p>
					)
				) : data.status === 'error' ? (
					<ErrorList errors={['There was an error parsing the results']} />
				) : null}
			</main>
		</div>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
