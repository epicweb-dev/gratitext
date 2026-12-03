import { test as base } from '@playwright/test'
import * as setCookieParser from 'set-cookie-parser'
import { createId } from '@paralleldrive/cuid2'
import type { Compilable, Selectable } from 'kysely'
import {
	getPasswordHash,
	getSessionExpirationDate,
	sessionKey,
} from '#app/utils/auth.server.ts'
import { batch, db } from '#app/utils/db.server.ts'
import type { DB } from '#app/utils/storage/schema.ts'
import { authSessionStorage } from '#app/utils/session.server.ts'
import { createUser } from './db-utils.ts'
import { deleteText } from './mocks/utils.ts'

export * from './db-utils.ts'
export { waitFor } from './mocks/utils.ts'

type GetOrInsertUserOptions = {
	id?: string
	username?: string
	password?: string
	phoneNumber?: string
	stripeId?: string
}

type User = Pick<
	Selectable<DB['User']>,
	'id' | 'phoneNumber' | 'username' | 'name'
>

/**
 * Retry a database operation with exponential backoff
 * Helps with transient database errors and race conditions
 */
async function retryDbOperation<T>(
	operation: () => Promise<T>,
	{ maxRetries = 3, baseDelayMs = 100 } = {},
): Promise<T> {
	let lastError: unknown
	for (let attempt = 0; attempt < maxRetries; attempt++) {
		try {
			return await operation()
		} catch (error) {
			lastError = error
			if (attempt < maxRetries - 1) {
				await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt))
			}
		}
	}
	throw lastError
}

async function getOrInsertUser({
	id,
	username,
	password,
	phoneNumber,
	stripeId,
}: GetOrInsertUserOptions = {}): Promise<User> {
	if (id) {
		return await retryDbOperation(() =>
			db
				.selectFrom('User')
				.select(['id', 'phoneNumber', 'username', 'name'])
				.where('id', '=', id)
				.executeTakeFirstOrThrow(),
		)
	} else {
		const userData = createUser()
		const userId = createId()
		const finalUsername = username ?? userData.username
		const finalPassword = password ?? userData.username
		const finalPhoneNumber = phoneNumber ?? userData.phoneNumber
		const passwordHash = await getPasswordHash(finalPassword)
		const now = new Date()
		const role = await db
			.selectFrom('Role')
			.select('id')
			.where('name', '=', 'user')
			.executeTakeFirst()
		const inserts: Compilable<unknown>[] = [
			db.insertInto('User').values({
				id: userId,
				...userData,
				phoneNumber: finalPhoneNumber,
				username: finalUsername,
				stripeId: stripeId ?? null,
				createdAt: now,
				updatedAt: now,
			}),
			db.insertInto('Password').values({ userId, hash: passwordHash }),
		]
		if (role) {
			inserts.push(
				db.insertInto('_RoleToUser').values({ A: role.id, B: userId }),
			)
		}
		return await retryDbOperation(async () => {
			await batch(inserts)
			return {
				id: userId,
				phoneNumber: finalPhoneNumber,
				username: finalUsername,
				name: userData.name,
			}
		})
	}
}

export const test = base.extend<{
	insertNewUser(options?: GetOrInsertUserOptions): Promise<User>
	login(options?: GetOrInsertUserOptions): Promise<User>
}>({
	insertNewUser: async ({}, use) => {
		let userId: string | undefined = undefined
		let userPhoneNumber: string | undefined = undefined
		// eslint-disable-next-line react-hooks/rules-of-hooks
		await use(async (options) => {
			const user = await getOrInsertUser(options)
			userId = user.id
			userPhoneNumber = user.phoneNumber
			// Clean up any stale fixtures for this phone number
			await deleteText(user.phoneNumber)
			return user
		})
		if (userId) {
			await db
				.deleteFrom('User')
				.where('id', '=', userId)
				.execute()
				.catch(() => {})
		}
		// Clean up fixtures after test
		if (userPhoneNumber) {
			await deleteText(userPhoneNumber)
		}
	},
	login: async ({ page }, use) => {
		let userId: string | undefined = undefined
		let userPhoneNumber: string | undefined = undefined
		// eslint-disable-next-line react-hooks/rules-of-hooks
		await use(async (options) => {
			const user = await getOrInsertUser(options)
			userId = user.id
			userPhoneNumber = user.phoneNumber
			// Clean up any stale fixtures for this phone number
			await deleteText(user.phoneNumber)

			const sessionId = createId()
			const now = new Date()
			await retryDbOperation(() =>
				db
					.insertInto('Session')
					.values({
						id: sessionId,
						expirationDate: getSessionExpirationDate({ isRenewal: false }),
						createdAt: now,
						updatedAt: now,
						userId: user.id,
					})
					.execute(),
			)

			const authSession = await authSessionStorage.getSession()
			authSession.set(sessionKey, sessionId)
			const cookieConfig = setCookieParser.parseString(
				await authSessionStorage.commitSession(authSession),
			) as any
			await page
				.context()
				.addCookies([{ ...cookieConfig, domain: 'localhost' }])
			return user
		})
		if (userId) await db.deleteFrom('User').where('id', '=', userId).execute()
		// Clean up fixtures after test
		if (userPhoneNumber) {
			await deleteText(userPhoneNumber)
		}
	},
})
export const { expect } = test
