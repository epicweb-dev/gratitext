import '#tests/setup/setup-test-env.ts'
import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import { expect, test } from 'bun:test'
import { createMessage, createRecipient, createUser } from '#tests/db-utils.ts'
import { sendNextTexts } from './cron-runner.server.ts'
import { getScheduleWindow } from './cron.server.ts'
import { db } from './db.server.ts'

async function createSourceNumber() {
	const now = new Date()
	await db
		.insertInto('SourceNumber')
		.values({
			id: createId(),
			phoneNumber: faker.phone.number(),
			createdAt: now,
			updatedAt: now,
		})
		.execute()
}

async function createSubscribedUser() {
	const now = new Date()
	const user = createUser()
	const id = createId()
	await db
		.insertInto('User')
		.values({
			id,
			...user,
			stripeId: faker.string.uuid(),
			createdAt: now,
			updatedAt: now,
		})
		.execute()
	return id
}

async function createRecipientWithMessage({
	userId,
	verified,
	scheduleCron,
	prevScheduledAt,
	nextScheduledAt,
	messageCreatedAt = new Date(),
	messageUpdatedAt = messageCreatedAt,
}: {
	userId: string
	verified: boolean
	scheduleCron: string
	prevScheduledAt: Date
	nextScheduledAt: Date
	messageCreatedAt?: Date
	messageUpdatedAt?: Date
}) {
	const recipientId = createId()
	const recipient = createRecipient()
	const now = new Date()
	await db
		.insertInto('Recipient')
		.values({
			id: recipientId,
			...recipient,
			verified,
			disabled: false,
			scheduleCron,
			prevScheduledAt,
			nextScheduledAt,
			lastRemindedAt: null,
			lastSentAt: null,
			userId,
			createdAt: now,
			updatedAt: now,
		})
		.execute()

	const message = createMessage()
	await db
		.insertInto('Message')
		.values({
			id: createId(),
			...message,
			sentAt: null,
			twilioId: null,
			createdAt: messageCreatedAt,
			updatedAt: messageUpdatedAt,
			recipientId,
		})
		.execute()
	return recipientId
}

test('does not send any texts if there are none to be sent', async () => {
	await createSourceNumber()
	await sendNextTexts()
})

test('does not send to unverified recipients', async () => {
	await createSourceNumber()
	const userId = await createSubscribedUser()
	const schedule = getScheduleWindow('*/1 * * * *', 'America/Denver')
	await createRecipientWithMessage({
		userId,
		verified: false,
		scheduleCron: '*/1 * * * *',
		prevScheduledAt: schedule.prevScheduledAt,
		nextScheduledAt: schedule.nextScheduledAt,
	})

	await sendNextTexts()
	const sentMessages = await db
		.selectFrom('Message')
		.select('id')
		.where('sentAt', 'is not', null)
		.execute()
	expect(sentMessages).toHaveLength(0)
})

test('sends a text if one is due', async () => {
	await createSourceNumber()
	const userId = await createSubscribedUser()
	const scheduleCron = '*/1 * * * *'
	const schedule = getScheduleWindow(scheduleCron, 'America/Denver')
	await createRecipientWithMessage({
		userId,
		verified: true,
		scheduleCron,
		prevScheduledAt: schedule.prevScheduledAt,
		nextScheduledAt: schedule.nextScheduledAt,
		messageCreatedAt: faker.date.past(),
		messageUpdatedAt: faker.date.past(),
	})

	await sendNextTexts()
	const unsentMessages = await db
		.selectFrom('Message')
		.select('id')
		.where('sentAt', 'is', null)
		.execute()
	expect(unsentMessages).toHaveLength(0)
})

test('does not send a text if it is too overdue', async () => {
	await createSourceNumber()
	const userId = await createSubscribedUser()
	const scheduleCron = '* * 1 * *'
	const now = new Date()
	const prevScheduledAt = new Date(now.getTime() - 1000 * 60 * 60)
	const nextScheduledAt = new Date(now.getTime() + 1000 * 60 * 5)
	await createRecipientWithMessage({
		userId,
		verified: true,
		scheduleCron,
		prevScheduledAt,
		nextScheduledAt,
		messageCreatedAt: new Date(prevScheduledAt.getTime() - 1000 * 60 * 2),
		messageUpdatedAt: new Date(prevScheduledAt.getTime() - 1000 * 60),
	})

	await sendNextTexts()
	const sentMessages = await db
		.selectFrom('Message')
		.select('id')
		.where('sentAt', 'is not', null)
		.execute()
	expect(sentMessages).toHaveLength(0)
})
