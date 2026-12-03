import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import type { Compilable } from 'kysely'
import { batch, db } from '#app/utils/db.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import {
	createMessage,
	createPassword,
	createRecipient,
	createUser,
	cleanupDb,
	seedAccessControl,
} from '../scripts/db-utils.ts'

async function seed() {
	console.log('🌱 Seeding...')
	console.time('🌱 Database has been seeded')

	await cleanupDb()
	await seedAccessControl()

	const now = new Date()
	await db
		.insertInto('SourceNumber')
		.values({
			id: createId(),
			phoneNumber: '555-555-5555',
			createdAt: now,
			updatedAt: now,
		})
		.execute()

	const userRole = await db
		.selectFrom('Role')
		.select('id')
		.where('name', '=', 'user')
		.executeTakeFirstOrThrow()
	const adminRole = await db
		.selectFrom('Role')
		.select('id')
		.where('name', '=', 'admin')
		.executeTakeFirstOrThrow()

	const randomUserCount = process.env.MINIMAL_SEED === 'true' ? 0 : 5
	for (let index = 0; index < randomUserCount; index++) {
		const userData = createUser()
		const userId = createId()
		const userNow = new Date()
		const recipientRows = Array.from(
			{ length: faker.number.int({ min: 1, max: 3 }) },
			() => makeRecipient(userId),
		)
		const messageRows = recipientRows.flatMap((recipient) =>
			Array.from({ length: faker.number.int({ min: 1, max: 3 }) }, () =>
				makeMessage(recipient.id),
			),
		)
		await batch([
			db.insertInto('User').values({
				id: userId,
				...userData,
				stripeId: null,
				createdAt: userNow,
				updatedAt: userNow,
			}),
			db.insertInto('Password').values({
				userId,
				hash: createPassword(userData.username).hash,
			}),
			db.insertInto('_RoleToUser').values({ A: userRole.id, B: userId }),
			db.insertInto('Recipient').values(recipientRows),
			db.insertInto('Message').values(messageRows),
		])
	}

	const adminId = createId()
	const adminNow = new Date()
	const hannah = makeRecipient(adminId, {
		name: 'Hannah',
		phoneNumber: '555-555-5465',
		verified: true,
		scheduleCron: '00 00 15 * * 1-5',
		timeZone: 'America/Denver',
	})
	const marty = makeRecipient(adminId, {
		name: 'Marty',
		phoneNumber: '+17035551212',
		verified: true,
		scheduleCron: '00 00 08 * * *',
		timeZone: 'America/Denver',
	})
	const adminMessages = [
		...[
			['Hey Hannah, I think you are great', '2024-05-30'],
			['You are amazing and I am so grateful for you', '2023-08-10'],
			['You look stunning today', '2023-07-15'],
			['Thank you for being such a wonderful friend', '2023-06-20'],
			['I am so lucky to have you in my life', '2023-05-10'],
			['You are a true inspiration', '2023-04-01'],
			['I am so grateful for the joy you bring to my life', '2023-03-15'],
			['You are a shining star', '2023-02-05'],
			['You are a gift to me and to the world', '2023-01-10'],
			['I am so grateful for your presence in my life', '2022-12-25'],
		].map(([content, sentAt], index) =>
			makeMessage(hannah.id, {
				content: content!,
				sentAt: new Date(sentAt!),
				order: index + 1,
			}),
		),
		...[
			'I love you',
			'You are amazing',
			'I am so grateful for you',
			'You are a true friend',
		].map((content, index) =>
			makeMessage(hannah.id, { content, order: index + 11 }),
		),
		...[
			['Happy birthday!', '2023-03-16'],
			['I hope you have a wonderful day', '2023-03-10'],
			['I wish you all the best', '2023-03-04'],
			['You are loved', '2023-02-20'],
			['Thank you for being such a great friend', '2023-02-14'],
			['I appreciate everything you do', '2023-02-07'],
			['You are an amazing person', '2023-01-31'],
		].map(([content, sentAt], index) =>
			makeMessage(marty.id, {
				content: content!,
				sentAt: new Date(sentAt!),
				order: index + 1,
			}),
		),
		...['You are loved', 'You are amazing', 'You are a true friend'].map(
			(content, index) => makeMessage(marty.id, { content, order: index + 8 }),
		),
	]

	const adminMessageInserts: Compilable<unknown>[] = []
	for (let index = 0; index < adminMessages.length; index += 12) {
		adminMessageInserts.push(
			db.insertInto('Message').values(adminMessages.slice(index, index + 12)),
		)
	}
	await batch([
		db.insertInto('User').values({
			id: adminId,
			username: 'kody',
			name: 'Kody',
			phoneNumber: '555-555-5639',
			stripeId: null,
			createdAt: adminNow,
			updatedAt: adminNow,
		}),
		db.insertInto('Password').values({
			userId: adminId,
			hash: createPassword('kodylovesyou').hash,
		}),
		db.insertInto('_RoleToUser').values([
			{ A: adminRole.id, B: adminId },
			{ A: userRole.id, B: adminId },
		]),
		db.insertInto('Recipient').values([hannah, marty]),
		...adminMessageInserts,
	])

	console.timeEnd('🌱 Database has been seeded')
}

function makeRecipient(
	userId: string,
	overrides: Partial<ReturnType<typeof createRecipient>> = {},
) {
	const now = new Date()
	return {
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
}

function makeMessage(
	recipientId: string,
	overrides: Partial<ReturnType<typeof createMessage>> & {
		content?: string
		sentAt?: Date | null
		order?: number
	} = {},
) {
	const now = new Date()
	const message = createMessage()
	return {
		id: createId(),
		...message,
		sentAt: message.sentAt ?? null,
		twilioId: message.twilioId ?? null,
		...overrides,
		recipientId,
		createdAt: now,
		updatedAt: now,
	}
}

try {
	await seed()
} catch (error) {
	console.error(error)
	process.exitCode = 1
} finally {
	sqliteStorage.close()
}
