import 'dotenv/config'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import bcrypt from 'bcryptjs'
import type { Compilable } from 'kysely'
import { batch, db } from '#app/utils/db.server.ts'
import { getScheduleWindow } from '#app/utils/cron.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import { cleanupDb, seedAccessControl } from './db-utils.ts'

type SeedOptions = {
	users: number
	recipientsPerUser: number
	messagesPerRecipient: number
	sentRatio: number
	messageBatchSize: number
	reset: boolean
	seed: number | null
}

const defaultOptions: SeedOptions = {
	users: 40,
	recipientsPerUser: 25,
	messagesPerRecipient: 200,
	sentRatio: 0.7,
	messageBatchSize: 1000,
	reset: false,
	seed: null,
}

const cronSchedules = [
	'0 0 9 * * 1-5',
	'0 30 12 * * *',
	'0 15 18 * * 1-5',
	'0 0 8 * * 0',
	'0 45 20 * * 1-5',
]

const timeZones = [
	'America/Denver',
	'America/New_York',
	'America/Chicago',
	'Europe/London',
]

const usedUsernames = new Set<string>()
const usedPhoneNumbers = new Set<string>()
type MessageRow = {
	id: string
	recipientId: string
	content: string
	sentAt: Date | null
	order: number
	twilioId: string | null
	createdAt: Date
	updatedAt: Date
}

function createPhoneNumber() {
	let phoneNumber = ''
	do {
		const digits = faker.string.numeric({ length: 10, allowLeadingZeros: true })
		phoneNumber = `+1${digits}`
	} while (usedPhoneNumbers.has(phoneNumber))
	usedPhoneNumbers.add(phoneNumber)
	return phoneNumber
}

function createUserData() {
	let username = ''
	do {
		username = `user_${createId()}`
			.slice(0, 20)
			.toLowerCase()
			.replace(/[^a-z0-9_]/g, '_')
	} while (usedUsernames.has(username))
	usedUsernames.add(username)

	return {
		username,
		name: faker.person.fullName(),
		phoneNumber: createPhoneNumber(),
	}
}

function createPassword(password: string) {
	return { hash: bcrypt.hashSync(password, 10) }
}

function parseNumber(value: unknown, fallback: number, name: string) {
	if (value === undefined || value === null || value === '') return fallback
	const parsed = Number(value)
	if (!Number.isFinite(parsed)) {
		throw new Error(`Invalid ${name}: ${value}`)
	}
	return parsed
}

function parseOptions(): SeedOptions {
	const { values } = parseArgs({
		options: {
			users: { type: 'string', short: 'u' },
			'recipients-per-user': { type: 'string' },
			'messages-per-recipient': { type: 'string' },
			'sent-ratio': { type: 'string' },
			'message-batch-size': { type: 'string' },
			reset: { type: 'boolean', short: 'r' },
			seed: { type: 'string' },
		},
		allowPositionals: true,
	})

	const users = parseNumber(
		values.users ?? process.env.BENCH_USERS,
		defaultOptions.users,
		'users',
	)
	const recipientsPerUser = parseNumber(
		values['recipients-per-user'] ?? process.env.BENCH_RECIPIENTS_PER_USER,
		defaultOptions.recipientsPerUser,
		'recipients-per-user',
	)
	const messagesPerRecipient = parseNumber(
		values['messages-per-recipient'] ??
			process.env.BENCH_MESSAGES_PER_RECIPIENT,
		defaultOptions.messagesPerRecipient,
		'messages-per-recipient',
	)
	const sentRatio = parseNumber(
		values['sent-ratio'] ?? process.env.BENCH_SENT_RATIO,
		defaultOptions.sentRatio,
		'sent-ratio',
	)
	const messageBatchSize = parseNumber(
		values['message-batch-size'] ?? process.env.BENCH_MESSAGE_BATCH_SIZE,
		defaultOptions.messageBatchSize,
		'message-batch-size',
	)
	const seedValue = parseNumber(
		values.seed ?? process.env.BENCH_SEED,
		NaN,
		'seed',
	)

	return {
		users: Math.max(0, Math.floor(users)),
		recipientsPerUser: Math.max(0, Math.floor(recipientsPerUser)),
		messagesPerRecipient: Math.max(0, Math.floor(messagesPerRecipient)),
		sentRatio: Math.min(1, Math.max(0, sentRatio)),
		messageBatchSize: Math.max(1, Math.floor(messageBatchSize)),
		reset: values.reset ?? false,
		seed: Number.isFinite(seedValue) ? seedValue : null,
	}
}

async function ensureAccessControl() {
	const permissionCount = await db
		.selectFrom('Permission')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.executeTakeFirstOrThrow()
	if (Number(permissionCount.count) === 0) await seedAccessControl()
}

async function ensureSourceNumber() {
	const existing = await db
		.selectFrom('SourceNumber')
		.select('id')
		.executeTakeFirst()
	if (existing) return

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
}

function buildMessageContent(index: number) {
	const messages = [
		'Thanks for being awesome.',
		'Thinking of you today.',
		'You make the world better.',
		'Grateful for your kindness.',
		'Hope you are doing well.',
	]
	return `${messages[index % messages.length]} ${faker.lorem.words({ min: 3, max: 6 })}`
}

async function seedLargeData(options: SeedOptions) {
	if (options.seed !== null) faker.seed(options.seed)

	console.log('Starting benchmark data load...')
	console.log(
		JSON.stringify(
			{
				users: options.users,
				recipientsPerUser: options.recipientsPerUser,
				messagesPerRecipient: options.messagesPerRecipient,
				sentRatio: options.sentRatio,
				messageBatchSize: options.messageBatchSize,
				reset: options.reset,
				seed: options.seed,
			},
			null,
			2,
		),
	)

	if (options.reset) {
		console.time('reset-db')
		await cleanupDb()
		console.timeEnd('reset-db')
	}

	console.time('base-data')
	await ensureAccessControl()
	const userRole = await db
		.selectFrom('Role')
		.select('id')
		.where('name', '=', 'user')
		.executeTakeFirstOrThrow()
	await ensureSourceNumber()
	console.timeEnd('base-data')

	const totalRecipients = options.users * options.recipientsPerUser
	const totalMessages = totalRecipients * options.messagesPerRecipient
	console.log(`Target recipients: ${totalRecipients}`)
	console.log(`Target messages: ${totalMessages}`)

	const fallbackSchedule = cronSchedules[0] ?? '0 0 9 * * 1-5'
	const fallbackTimeZone = timeZones[0] ?? 'America/Denver'
	const messageBatch: MessageRow[] = []
	const lastSentUpdates: Compilable<unknown>[] = []
	const progressInterval = Math.max(1, Math.floor(options.users / 10))
	const loadStart = performance.now()

	for (let userIndex = 0; userIndex < options.users; userIndex++) {
		const userData = createUserData()
		const userId = createId()
		const userNow = new Date()
		await batch([
			db.insertInto('User').values({
				id: userId,
				...userData,
				stripeId: `cus_${createId()}`,
				createdAt: userNow,
				updatedAt: userNow,
			}),
			db.insertInto('Password').values({
				userId,
				hash: createPassword(userData.username).hash,
			}),
			db.insertInto('_RoleToUser').values({ A: userRole.id, B: userId }),
		])

		const now = new Date()
		const recipients = Array.from(
			{ length: options.recipientsPerUser },
			(_, index) => {
				const lastRemindedAt =
					Math.random() > 0.5
						? new Date(Date.now() - 1000 * 60 * 60 * 24 * 30)
						: null
				const scheduleCron =
					cronSchedules[index % cronSchedules.length] ?? fallbackSchedule
				const timeZone = timeZones[index % timeZones.length] ?? fallbackTimeZone
				const scheduleWindow = getScheduleWindow(
					scheduleCron,
					timeZone,
					new Date(),
				)
				return {
					id: createId(),
					userId,
					name: faker.person.fullName(),
					phoneNumber: createPhoneNumber(),
					verified: true,
					disabled: false,
					scheduleCron,
					timeZone,
					prevScheduledAt: scheduleWindow.prevScheduledAt,
					nextScheduledAt: scheduleWindow.nextScheduledAt,
					lastRemindedAt,
					lastSentAt: null,
					createdAt: now,
					updatedAt: now,
				}
			},
		)
		if (recipients.length) {
			await db.insertInto('Recipient').values(recipients).execute()
		}

		for (const recipient of recipients) {
			let lastSentAt: Date | null = null
			const sentCount = Math.floor(
				options.messagesPerRecipient * options.sentRatio,
			)
			for (
				let messageIndex = 0;
				messageIndex < options.messagesPerRecipient;
				messageIndex++
			) {
				const isSent = messageIndex < sentCount
				const sentAt = isSent ? faker.date.recent({ days: 90 }) : null
				if (sentAt && (!lastSentAt || sentAt > lastSentAt)) {
					lastSentAt = sentAt
				}

				messageBatch.push({
					id: createId(),
					recipientId: recipient.id,
					content: buildMessageContent(messageIndex),
					sentAt,
					order: messageIndex + 1,
					twilioId: sentAt ? createId() : null,
					createdAt: now,
					updatedAt: now,
				})

				if (messageBatch.length >= options.messageBatchSize) {
					await db.insertInto('Message').values(messageBatch).execute()
					messageBatch.length = 0
				}
			}
			if (lastSentAt) {
				lastSentUpdates.push(
					db
						.updateTable('Recipient')
						.set({ lastSentAt, updatedAt: new Date() })
						.where('id', '=', recipient.id),
				)
				if (lastSentUpdates.length >= 50) {
					await batch(lastSentUpdates.splice(0), { atomic: false })
				}
			}
		}

		if ((userIndex + 1) % progressInterval === 0) {
			const elapsed = Math.round(performance.now() - loadStart)
			console.log(
				`Loaded ${userIndex + 1}/${options.users} users in ${elapsed}ms`,
			)
		}
	}

	if (messageBatch.length) {
		await db.insertInto('Message').values(messageBatch).execute()
	}
	if (lastSentUpdates.length) {
		await batch(lastSentUpdates, { atomic: false })
	}

	const users = await db
		.selectFrom('User')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.executeTakeFirstOrThrow()
	const recipients = await db
		.selectFrom('Recipient')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.executeTakeFirstOrThrow()
	const messages = await db
		.selectFrom('Message')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.executeTakeFirstOrThrow()

	console.log('Load complete.')
	console.log(
		JSON.stringify(
			{
				users: Number(users.count),
				recipients: Number(recipients.count),
				messages: Number(messages.count),
			},
			null,
			2,
		),
	)
}

const options = parseOptions()

await seedLargeData(options)
	.catch((error) => {
		console.error('Benchmark data load failed:', error)
		process.exitCode = 1
	})
	.finally(() => {
		sqliteStorage.close()
	})
