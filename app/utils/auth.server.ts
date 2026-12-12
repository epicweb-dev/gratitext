import { createId } from '@paralleldrive/cuid2'
import bcrypt from 'bcryptjs'
import type { Selectable } from 'kysely'
import { redirect } from 'react-router'
import { safeRedirect } from 'remix-utils/safe-redirect'
import { batch, db } from './db.server.ts'
import { combineHeaders } from './misc.tsx'
import type { DB } from './storage/schema.ts'
import { authSessionStorage } from './session.server.ts'

type User = Selectable<DB['User']>
type Password = Selectable<DB['Password']>

// Session expiration constants
export const SESSION_IDLE_TIMEOUT = 1000 * 60 * 60 * 24 * 14 // 14 days
export const SESSION_ABSOLUTE_MAX_LIFETIME = 1000 * 60 * 60 * 24 * 90 // 90 days

export const getSessionExpirationDate = ({
	isRenewal,
	originalCreatedAt,
}: {
	isRenewal: boolean
	originalCreatedAt?: Date
}) => {
	if (isRenewal && originalCreatedAt) {
		// For renewals, calculate the maximum possible expiration date
		// based on the original session creation time
		const maxPossibleExpiration = new Date(
			originalCreatedAt.getTime() + SESSION_ABSOLUTE_MAX_LIFETIME,
		)
		const idleTimeoutExpiration = new Date(Date.now() + SESSION_IDLE_TIMEOUT)

		// Return the earlier of the two to enforce absolute maximum lifetime
		return maxPossibleExpiration < idleTimeoutExpiration
			? maxPossibleExpiration
			: idleTimeoutExpiration
	} else {
		// For new sessions, use absolute max lifetime
		return new Date(Date.now() + SESSION_ABSOLUTE_MAX_LIFETIME)
	}
}

export const sessionKey = 'sessionId'

// WeakMap to associate session renewals with requests
const sessionRenewalMap = new WeakMap<
	Request,
	{ sessionId: string; expirationDate: Date }
>()
const userIdByRequest = new WeakMap<Request, Promise<string | null>>()

/**
 * Get session renewal info for a request if it exists
 */
export function getSessionRenewal(request: Request) {
	return sessionRenewalMap.get(request)
}

export async function getUserId(request: Request) {
	const cookie = request.headers.get('cookie')
	if (!cookie) return null

	const cachedUserId = userIdByRequest.get(request)
	if (cachedUserId) {
		return cachedUserId
	}

	const userIdPromise = (async () => {
		const authSession = await authSessionStorage.getSession(cookie)
		const sessionId = authSession.get(sessionKey)
		if (!sessionId) return null

		const session = await db
			.selectFrom('Session')
			.select(['id', 'expirationDate', 'createdAt', 'userId'])
			.where('id', '=', sessionId)
			.executeTakeFirst()

		if (!session) {
			throw redirect('/', {
				headers: {
					'set-cookie': await authSessionStorage.destroySession(authSession),
				},
			})
		}

		if (session.expirationDate <= new Date()) {
			void db
				.deleteFrom('Session')
				.where('id', '=', sessionId)
				.execute()
				.catch(() => {})
			throw redirect('/', {
				headers: {
					'set-cookie': await authSessionStorage.destroySession(authSession),
				},
			})
		}

		// Check if session needs renewal (within 7 days of expiration)
		const sevenDaysFromNow = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7)
		const needsRenewal = session.expirationDate < sevenDaysFromNow

		// Check if session has reached absolute max lifetime
		const absoluteMaxExpiration = new Date(
			session.createdAt.getTime() + SESSION_ABSOLUTE_MAX_LIFETIME,
		)
		const hasReachedMaxLifetime = new Date() >= absoluteMaxExpiration

		if (hasReachedMaxLifetime) {
			// Session has reached absolute max lifetime, force logout
			// Use deleteMany to handle concurrent deletions gracefully
			void db
				.deleteFrom('Session')
				.where('id', '=', sessionId)
				.execute()
				.catch(() => {})
			throw redirect('/', {
				headers: {
					'set-cookie': await authSessionStorage.destroySession(authSession),
				},
			})
		}

		if (needsRenewal) {
			// Create new session with rotated ID and extended expiration
			// Pass the original creation time to enforce absolute maximum lifetime
			const newSession = {
				id: createId(),
				expirationDate: getSessionExpirationDate({
					isRenewal: true,
					originalCreatedAt: session.createdAt,
				}),
				createdAt: session.createdAt,
				updatedAt: new Date(),
				userId: session.userId,
			}
			await db.insertInto('Session').values(newSession).execute()

			// Update the session in the cookie
			authSession.set(sessionKey, newSession.id)

			// Delete the old session
			// Use deleteMany to handle concurrent deletions gracefully
			void db
				.deleteFrom('Session')
				.where('id', '=', sessionId)
				.execute()
				.catch(() => {})

			// Store the new session info in WeakMap for entry.server.tsx to handle
			sessionRenewalMap.set(request, {
				sessionId: newSession.id,
				expirationDate: newSession.expirationDate,
			})
		}

		return session.userId
	})()

	userIdByRequest.set(request, userIdPromise)
	return userIdPromise
}

export async function requireUserId(
	request: Request,
	{ redirectTo }: { redirectTo?: string | null } = {},
) {
	const userId = await getUserId(request)
	if (!userId) {
		const requestUrl = new URL(request.url)
		redirectTo =
			redirectTo === null
				? null
				: (redirectTo ?? `${requestUrl.pathname}${requestUrl.search}`)
		const loginParams = redirectTo ? new URLSearchParams({ redirectTo }) : null
		const loginRedirect = ['/login', loginParams?.toString()]
			.filter(Boolean)
			.join('?')
		throw redirect(loginRedirect)
	}
	return userId
}

export async function requireAnonymous(request: Request) {
	const userId = await getUserId(request)
	if (userId) {
		throw redirect('/')
	}
}

export async function login({
	identifier,
	countryCode,
	password,
}: {
	identifier: string
	countryCode?: string
	password: string
}) {
	const normalizedIdentifier = identifier.trim()
	const phoneCandidates = new Set<string>()
	if (normalizedIdentifier) {
		phoneCandidates.add(normalizedIdentifier)
		phoneCandidates.add(normalizedIdentifier.replace(/\s+/g, ''))
	}

	const digitsOnly = normalizedIdentifier.replace(/\D/g, '')
	if (digitsOnly) {
		phoneCandidates.add(digitsOnly)
		if (countryCode) {
			phoneCandidates.add(`${countryCode}${digitsOnly}`.replace(/\s+/g, ''))
		}
		if (normalizedIdentifier.startsWith('+')) {
			phoneCandidates.add(`+${digitsOnly}`)
		}
	}
	const phoneCandidateList = [...phoneCandidates].filter(Boolean)
	const user = await db
		.selectFrom('User')
		.innerJoin('Password', 'Password.userId', 'User.id')
		.select(['User.id', 'Password.hash'])
		.where((eb) =>
			eb.or([
				eb('User.username', '=', normalizedIdentifier.toLowerCase()),
				...(phoneCandidateList.length
					? [eb('User.phoneNumber', 'in', phoneCandidateList)]
					: []),
			]),
		)
		.executeTakeFirst()
	if (!user) return null

	const isValid = await bcrypt.compare(password, user.hash)
	if (!isValid) return null

	const session = {
		id: createId(),
		expirationDate: getSessionExpirationDate({ isRenewal: false }),
		createdAt: new Date(),
		updatedAt: new Date(),
		userId: user.id,
	}
	await db.insertInto('Session').values(session).execute()
	return session
}

export async function resetUserPassword({
	username,
	password,
}: {
	username: User['username']
	password: string
}) {
	const hashedPassword = await getPasswordHash(password)
	const result = await db
		.updateTable('Password')
		.set({ hash: hashedPassword })
		.where(
			'userId',
			'in',
			db.selectFrom('User').select('id').where('username', '=', username),
		)
		.executeTakeFirst()
	if (!result.numUpdatedRows) throw new Error('User password not found')
}

export async function signup({
	phoneNumber,
	username,
	password,
	name,
}: {
	phoneNumber: User['phoneNumber']
	username: User['username']
	name: User['name']
	password: string
}) {
	const hashedPassword = await getPasswordHash(password)

	const role = await db
		.selectFrom('Role')
		.select('id')
		.where('name', '=', 'user')
		.executeTakeFirstOrThrow()
	const now = new Date()
	const userId = createId()
	const session = {
		id: createId(),
		expirationDate: getSessionExpirationDate({ isRenewal: false }),
		createdAt: now,
		updatedAt: now,
		userId,
	}
	await batch([
		db
			.insertInto('User')
			.values({
				id: userId,
				phoneNumber,
				username: username.toLowerCase(),
				name,
				createdAt: now,
				updatedAt: now,
			}),
		db.insertInto('Password').values({ hash: hashedPassword, userId }),
		db.insertInto('_RoleToUser').values({ A: role.id, B: userId }),
		db.insertInto('Session').values(session),
	])
	return session
}

export async function logout(
	{
		request,
		redirectTo = '/',
	}: {
		request: Request
		redirectTo?: string
	},
	responseInit?: ResponseInit,
) {
	const authSession = await authSessionStorage.getSession(
		request.headers.get('cookie'),
	)
	const sessionId = authSession.get(sessionKey)
	// if this fails, we still need to delete the session from the user's browser
	// and it doesn't do any harm staying in the db anyway.
	if (sessionId) {
		// the .catch is important because that's what triggers the query.
		void db
			.deleteFrom('Session')
			.where('id', '=', sessionId)
			.execute()
			.catch(() => {})
	}
	throw redirect(safeRedirect(redirectTo), {
		...responseInit,
		headers: combineHeaders(
			{ 'set-cookie': await authSessionStorage.destroySession(authSession) },
			responseInit?.headers,
		),
	})
}

export async function getPasswordHash(password: string) {
	const hash = await bcrypt.hash(password, 10)
	return hash
}

export async function verifyUserPassword(
	where: Pick<User, 'username'> | Pick<User, 'id'>,
	password: Password['hash'],
) {
	const userWithPassword = await db
		.selectFrom('User')
		.innerJoin('Password', 'Password.userId', 'User.id')
		.select(['User.id', 'Password.hash'])
		.where((eb) => {
			if ('id' in where) return eb('User.id', '=', where.id)
			return eb('User.username', '=', where.username)
		})
		.executeTakeFirst()

	if (!userWithPassword) return null

	const isValid = await bcrypt.compare(password, userWithPassword.hash)

	if (!isValid) {
		return null
	}

	return { id: userWithPassword.id }
}
