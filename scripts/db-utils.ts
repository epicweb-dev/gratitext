import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import bcrypt from 'bcryptjs'
import { UniqueEnforcer } from 'enforce-unique'
import type { Selectable } from 'kysely'
import { getScheduleWindow } from '#app/utils/cron.server.ts'
import { batch, db, storage } from '#app/utils/db.server.ts'
import type { DB } from '#app/utils/storage/schema.ts'
import {
	NEXT_SCHEDULE_SENTINEL_DATE,
	PREV_SCHEDULE_SENTINEL_DATE,
} from '#app/utils/schedule-constants.server.ts'

const uniqueUsernameEnforcer = new UniqueEnforcer()
const uniquePhoneEnforcer = new UniqueEnforcer()

export function createPhoneNumber({
	countryCode = '+1',
	includeCountryCode = true,
}: { countryCode?: string; includeCountryCode?: boolean } = {}) {
	return uniquePhoneEnforcer.enforce(() => {
		const digits = faker.string.numeric({ length: 10, allowLeadingZeros: true })
		return includeCountryCode ? `${countryCode}${digits}` : digits
	})
}

export function createUser() {
	const firstName = faker.person.firstName()
	const lastName = faker.person.lastName()

	const username = uniqueUsernameEnforcer
		.enforce(() => {
			return (
				faker.string.alphanumeric({ length: 2 }) +
				'_' +
				faker.internet.username({
					firstName: firstName.toLowerCase(),
					lastName: lastName.toLowerCase(),
				})
			)
		})
		.slice(0, 20)
		.toLowerCase()
		.replace(/[^a-z0-9_]/g, '_')
	return {
		username,
		name: `${firstName} ${lastName}`,
		phoneNumber: createPhoneNumber(),
	}
}

export function createPassword(password: string = faker.internet.password()) {
	return {
		hash: bcrypt.hashSync(password, 10),
	}
}

export function createMessage() {
	const sentAt = Math.random() > 0.5 ? faker.date.recent() : undefined
	return {
		content: faker.lorem.sentence(),
		sentAt,
		twilioId: sentAt ? faker.string.uuid() : undefined,
		order: faker.number.float({ min: 0, max: 100, multipleOf: 0.0000000001 }),
	}
}

export function createRecipient() {
	const scheduleCron = faker.system.cron()
	const timeZone = 'America/Denver'

	// Compute schedule window, using sentinel date if cron is invalid
	let scheduleData: { prevScheduledAt: Date; nextScheduledAt: Date }
	try {
		scheduleData = getScheduleWindow(scheduleCron, timeZone)
	} catch {
		scheduleData = {
			prevScheduledAt: PREV_SCHEDULE_SENTINEL_DATE,
			nextScheduledAt: NEXT_SCHEDULE_SENTINEL_DATE,
		}
	}

	return {
		phoneNumber: createPhoneNumber(),
		name: faker.person.fullName(),
		verified: faker.datatype.boolean(),
		scheduleCron,
		timeZone,
		prevScheduledAt: scheduleData.prevScheduledAt,
		nextScheduledAt: scheduleData.nextScheduledAt,
	}
}

type RecipientOverrides = Partial<
	Omit<Selectable<DB['Recipient']>, 'id' | 'userId' | 'createdAt' | 'updatedAt'>
>

export async function insertRecipient(
	userId: string,
	overrides: RecipientOverrides = {},
) {
	const now = new Date()
	const values = {
		id: createId(),
		...createRecipient(),
		disabled: false,
		lastRemindedAt: null,
		lastSentAt: null,
		...overrides,
		userId,
		createdAt: now,
		updatedAt: now,
	}
	await db.insertInto('Recipient').values(values).execute()
	return values
}

type MessageOverrides = Partial<
	Omit<
		Selectable<DB['Message']>,
		'id' | 'recipientId' | 'createdAt' | 'updatedAt'
	>
>

export async function insertMessage(
	recipientId: string,
	overrides: MessageOverrides = {},
) {
	const now = new Date()
	const generated = createMessage()
	const values = {
		id: createId(),
		content: generated.content,
		order: generated.order,
		sentAt: generated.sentAt ?? null,
		twilioId: generated.twilioId ?? null,
		...overrides,
		recipientId,
		createdAt: now,
		updatedAt: now,
	}
	await db.insertInto('Message').values(values).execute()
	return values
}

export async function seedAccessControl() {
	const now = new Date()
	const entities = ['user', 'recipient', 'message']
	const actions = ['create', 'read', 'update', 'delete']
	const accesses = ['own', 'any'] as const
	const permissions = entities.flatMap((entity) =>
		actions.flatMap((action) =>
			accesses.map((access) => ({
				id: createId(),
				entity,
				action,
				access,
				createdAt: now,
				updatedAt: now,
			})),
		),
	)
	const userRoleId = createId()
	const adminRoleId = createId()
	const links = permissions.flatMap((permission) => {
		const roleId = permission.access === 'own' ? userRoleId : adminRoleId
		return [{ A: permission.id, B: roleId }]
	})

	await db.insertInto('Permission').values(permissions).execute()
	await batch([
		db
			.insertInto('Role')
			.values({ id: userRoleId, name: 'user', createdAt: now, updatedAt: now }),
		db.insertInto('Role').values({
			id: adminRoleId,
			name: 'admin',
			createdAt: now,
			updatedAt: now,
		}),
		db.insertInto('_PermissionToRole').values(links),
	])
}

export async function cleanupDb() {
	const tables = await storage.sql(
		`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_kody_migrations', '_prisma_migrations');`,
	)

	try {
		await storage.sql('PRAGMA foreign_keys = OFF')
		await storage.sqlBatch(
			tables.rows.map((row: Record<string, unknown>) => ({
				query: `DELETE FROM "${String(row.name).replaceAll('"', '""')}"`,
			})),
		)
	} catch (error) {
		console.error('Error cleaning up database:', error)
	} finally {
		await storage.sql('PRAGMA foreign_keys = ON')
	}
}
