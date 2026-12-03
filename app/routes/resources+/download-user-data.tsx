import { data as json, type LoaderFunctionArgs } from 'react-router'
import { requireUserId } from '#app/utils/auth.server.ts'
import { db } from '#app/utils/db.server.ts'

const pageSize = 500

export async function loader({ request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const user = await db
		.selectFrom('User')
		.selectAll()
		.where('id', '=', userId)
		.executeTakeFirstOrThrow()
	const [recipients, sessions, roles] = await Promise.all([
		getAllPages((limit, offset) =>
			db
				.selectFrom('Recipient')
				.selectAll()
				.where('userId', '=', userId)
				.orderBy('id')
				.limit(limit)
				.offset(offset)
				.execute(),
		),
		getAllPages((limit, offset) =>
			db
				.selectFrom('Session')
				.selectAll()
				.where('userId', '=', userId)
				.orderBy('id')
				.limit(limit)
				.offset(offset)
				.execute(),
		),
		getAllPages((limit, offset) =>
			db
				.selectFrom('Role')
				.innerJoin('_RoleToUser', '_RoleToUser.A', 'Role.id')
				.select([
					'Role.id',
					'Role.name',
					'Role.description',
					'Role.createdAt',
					'Role.updatedAt',
				])
				.where('_RoleToUser.B', '=', userId)
				.orderBy('Role.id')
				.limit(limit)
				.offset(offset)
				.execute(),
		),
	])

	return json({ user: { ...user, recipients, sessions, roles } })
}

async function getAllPages<T>(
	fetchPage: (limit: number, offset: number) => Promise<T[]>,
) {
	const results: T[] = []
	for (let offset = 0; ; offset += pageSize) {
		const page = await fetchPage(pageSize, offset)
		results.push(...page)
		if (page.length < pageSize) return results
	}
}
