import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import { expect, spyOn, test } from 'bun:test'
import { createMessage, createRecipient, createUser } from '#tests/db-utils.ts'
import { consoleError } from '#tests/setup/setup-test-env.ts'
import { getScheduleWindow } from './cron.server.ts'
import { db } from './db.server.ts'
import { sendNextTexts } from './send-next-texts.server.ts'
import { sendText, sendTextToRecipient } from './text.server.ts'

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
	lastRemindedAt = new Date(),
}: {
	userId: string
	verified: boolean
	scheduleCron: string
	prevScheduledAt: Date
	nextScheduledAt: Date
	messageCreatedAt?: Date
	messageUpdatedAt?: Date
	lastRemindedAt?: Date | null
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
			lastRemindedAt,
			lastSentAt: null,
			userId,
			createdAt: now,
			updatedAt: now,
		})
		.execute()

	const message = createMessage()
	const messageId = createId()
	await db
		.insertInto('Message')
		.values({
			id: messageId,
			...message,
			sentAt: null,
			twilioId: null,
			createdAt: messageCreatedAt,
			updatedAt: messageUpdatedAt,
			recipientId,
		})
		.execute()
	return { recipientId, messageId, messageContent: message.content }
}

async function createDueRecipient() {
	await createSourceNumber()
	const userId = await createSubscribedUser()
	const scheduleCron = '*/1 * * * *'
	const schedule = getScheduleWindow(scheduleCron, 'America/Denver')
	const messageCreatedAt = new Date(schedule.prevScheduledAt.getTime() - 60_000)
	return createRecipientWithMessage({
		userId,
		verified: true,
		scheduleCron,
		prevScheduledAt: schedule.prevScheduledAt,
		nextScheduledAt: schedule.nextScheduledAt,
		messageCreatedAt,
		messageUpdatedAt: messageCreatedAt,
		lastRemindedAt: new Date(),
	})
}

async function createReminderRecipient() {
	const { recipientId, messageId } = await createDueRecipient()
	const recipient = await db
		.selectFrom('Recipient')
		.select('prevScheduledAt')
		.where('id', '=', recipientId)
		.executeTakeFirstOrThrow()
	const sentAt = recipient.prevScheduledAt!
	await db
		.updateTable('Message')
		.set({ sentAt, updatedAt: sentAt })
		.where('id', '=', messageId)
		.execute()
	await db
		.updateTable('Recipient')
		.set({
			lastSentAt: sentAt,
			lastRemindedAt: new Date(sentAt.getTime() - 60_000),
		})
		.where('id', '=', recipientId)
		.execute()
	return recipientId
}

function enableNodeSmsForTest() {
	const previousKodyBuild = process.env.KODY_BUILD
	process.env.KODY_BUILD = 'false'
	return () => {
		if (previousKodyBuild === undefined) delete process.env.KODY_BUILD
		else process.env.KODY_BUILD = previousKodyBuild
	}
}

function twilioSuccess(sid = `SM-${createId()}`) {
	return new Response(
		JSON.stringify({
			sid,
			status: 'queued',
			error_code: null,
			error_message: null,
		}),
		{ status: 201, headers: { 'Content-Type': 'application/json' } },
	)
}

function twilioMessageList(
	messages: Array<{ sid: string; body: string; date_created: string }>,
) {
	return new Response(JSON.stringify({ messages }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
	})
}

function stubTwilioFetch({
	post,
	get,
}: {
	post?: (url: string, init?: RequestInit) => Response | Promise<Response>
	get?: (url: string, init?: RequestInit) => Response | Promise<Response>
} = {}) {
	let postCount = 0
	const originalFetch = globalThis.fetch
	const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
		(async (input, init) => {
			const url = input instanceof Request ? input.url : String(input)
			if (!url.startsWith('https://api.twilio.com/')) {
				return originalFetch(input, init)
			}

			const method = (init?.method ??
				(input instanceof Request ? input.method : 'GET')
			).toUpperCase()
			if (method === 'POST') {
				postCount++
				return post ? post(url, init) : twilioSuccess()
			}
			if (method === 'GET') {
				return get ? get(url, init) : twilioMessageList([])
			}
			return originalFetch(input, init)
		}) as typeof fetch,
	)

	return {
		fetchSpy,
		get postCount() {
			return postCount
		},
	}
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

test('limits scheduled SMS attempts to 200 and logs deferred recipients', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch()
	const infoSpy = spyOn(console, 'info').mockImplementation(() => {})

	try {
		await createSourceNumber()
		const scheduleCron = '*/1 * * * *'
		const schedule = getScheduleWindow(scheduleCron, 'America/Denver')
		const messageTime = new Date(schedule.prevScheduledAt.getTime() - 60_000)
		const recipientIds: string[] = []

		for (let userIndex = 0; userIndex < 21; userIndex++) {
			const userId = await createSubscribedUser()
			const recipientCount = userIndex < 20 ? 10 : 1
			for (let recipientIndex = 0; recipientIndex < recipientCount; recipientIndex++) {
				const { recipientId } = await createRecipientWithMessage({
					userId,
					verified: true,
					scheduleCron,
					prevScheduledAt: schedule.prevScheduledAt,
					nextScheduledAt: schedule.nextScheduledAt,
					messageCreatedAt: messageTime,
					messageUpdatedAt: messageTime,
				})
				recipientIds.push(recipientId)
			}
		}

		await sendNextTexts()

		expect(twilio.postCount).toBe(200)
		expect(
			await db
				.selectFrom('SendClaim')
				.select('key')
				.where('recipientId', 'in', recipientIds)
				.execute(),
		).toHaveLength(200)
		expect(
			await db
				.selectFrom('Message')
				.select('id')
				.where('recipientId', 'in', recipientIds)
				.where('sentAt', 'is', null)
				.execute(),
		).toHaveLength(1)
		expect(infoSpy).toHaveBeenCalledWith(
			'Deferred recipients after per-run SMS send limit',
			{ limit: 200, count: 1 },
		)
	} finally {
		twilio.fetchSpy.mockRestore()
		infoSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('does not fetch or update state for a Kody SMS dry run', async () => {
	const userId = await createSubscribedUser()
	const schedule = getScheduleWindow('*/1 * * * *', 'America/Denver')
	const { recipientId, messageId } = await createRecipientWithMessage({
		userId,
		verified: true,
		scheduleCron: '*/1 * * * *',
		prevScheduledAt: schedule.prevScheduledAt,
		nextScheduledAt: schedule.nextScheduledAt,
	})
	const recipientBefore = await db
		.selectFrom('Recipient')
		.select([
			'prevScheduledAt',
			'nextScheduledAt',
			'lastSentAt',
			'updatedAt',
		])
		.where('id', '=', recipientId)
		.executeTakeFirstOrThrow()
	const messageBefore = await db
		.selectFrom('Message')
		.select(['sentAt', 'twilioId', 'updatedAt'])
		.where('id', '=', messageId)
		.executeTakeFirstOrThrow()
	const previousKodyBuild = process.env.KODY_BUILD
	const previousSmsLive = process.env.SMS_LIVE
	process.env.KODY_BUILD = 'true'
	delete process.env.SMS_LIVE
	const fetchSpy = spyOn(globalThis, 'fetch')
	const infoSpy = spyOn(console, 'info').mockImplementation(() => {})

	try {
		const result = await sendTextToRecipient({ recipientId, messageId })
		expect(result).toEqual({
			status: 'error',
			error: 'SMS sending is disabled in Kody until SMS_LIVE is true.',
		})
		expect(fetchSpy).not.toHaveBeenCalled()
		expect(
			await db
				.selectFrom('SendClaim')
				.select('key')
				.where('recipientId', '=', recipientId)
				.execute(),
		).toHaveLength(0)
		expect(infoSpy.mock.calls).toEqual([
			['Kody SMS dry-run', { recipientId, messageId }],
		])
		expect(
			await db
				.selectFrom('Recipient')
				.select([
					'prevScheduledAt',
					'nextScheduledAt',
					'lastSentAt',
					'updatedAt',
				])
				.where('id', '=', recipientId)
				.executeTakeFirstOrThrow(),
		).toEqual(recipientBefore)
		expect(
			await db
				.selectFrom('Message')
				.select(['sentAt', 'twilioId', 'updatedAt'])
				.where('id', '=', messageId)
				.executeTakeFirstOrThrow(),
		).toEqual(messageBefore)
	} finally {
		fetchSpy.mockRestore()
		infoSpy.mockRestore()
		if (previousKodyBuild === undefined) delete process.env.KODY_BUILD
		else process.env.KODY_BUILD = previousKodyBuild
		if (previousSmsLive === undefined) delete process.env.SMS_LIVE
		else process.env.SMS_LIVE = previousSmsLive
	}
})

test('blocks verification-code SMS in Kody when SMS_LIVE is unset', async () => {
	const previousKodyBuild = process.env.KODY_BUILD
	const previousSmsLive = process.env.SMS_LIVE
	process.env.KODY_BUILD = 'true'
	delete process.env.SMS_LIVE
	const fetchSpy = spyOn(globalThis, 'fetch')
	const infoSpy = spyOn(console, 'info').mockImplementation(() => {})
	try {
		const result = await sendText({
			to: '+15555550123',
			message: 'verification code',
			recipientId: 'recipient-test-id',
			messageId: 'message-test-id',
		})
		expect(result).toEqual({
			status: 'error',
			error: 'SMS sending is disabled in Kody until SMS_LIVE is true.',
		})
		expect(fetchSpy).not.toHaveBeenCalled()
		expect(infoSpy.mock.calls).toEqual([
			[
				'Kody SMS dry-run',
				{ recipientId: 'recipient-test-id', messageId: 'message-test-id' },
			],
		])
	} finally {
		fetchSpy.mockRestore()
		infoSpy.mockRestore()
		if (previousKodyBuild === undefined) delete process.env.KODY_BUILD
		else process.env.KODY_BUILD = previousKodyBuild
		if (previousSmsLive === undefined) delete process.env.SMS_LIVE
		else process.env.SMS_LIVE = previousSmsLive
	}
})

test('concurrent due sends claim the message once', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch()
	try {
		const { recipientId } = await createDueRecipient()
		await Promise.all([sendNextTexts(), sendNextTexts()])
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select('status')
				.where('recipientId', '=', recipientId)
				.execute(),
		).toEqual([{ status: 'sent' }])
		expect(
			await db
				.selectFrom('Message')
				.select('sentAt')
				.where('recipientId', '=', recipientId)
				.where('sentAt', 'is not', null)
				.execute(),
		).toHaveLength(1)
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('retry after a successful due send does not post again', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch()
	try {
		const { recipientId } = await createDueRecipient()
		await sendNextTexts()
		await sendNextTexts()
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select('status')
				.where('recipientId', '=', recipientId)
				.execute(),
		).toEqual([{ status: 'sent' }])
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('concurrent reminders claim the schedule once', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch()
	try {
		const recipientId = await createReminderRecipient()
		await Promise.all([sendNextTexts(), sendNextTexts()])
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select(['kind', 'messageId', 'status'])
				.where('recipientId', '=', recipientId)
				.execute(),
		).toEqual([{ kind: 'reminder', messageId: null, status: 'sent' }])
		expect(
			(await db
				.selectFrom('Recipient')
				.select('lastRemindedAt')
				.where('id', '=', recipientId)
				.executeTakeFirstOrThrow()).lastRemindedAt,
		).toBeInstanceOf(Date)
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('reconciles an ambiguous due send without posting again', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	let listMessages: Array<{
		sid: string
		body: string
		date_created: string
	}> = []
	const twilio = stubTwilioFetch({
		post: async () => {
			throw new Error('Simulated Twilio response loss')
		},
		get: async () => twilioMessageList(listMessages),
	})
	try {
		const { recipientId, messageId, messageContent } =
			await createDueRecipient()
		await expect(sendNextTexts()).rejects.toThrow()
		expect(twilio.postCount).toBe(1)
		const claim = await db
			.selectFrom('SendClaim')
			.selectAll()
			.where('recipientId', '=', recipientId)
			.executeTakeFirstOrThrow()
		expect(claim.status).toBe('pending')

		const claimedAt = new Date(Date.now() - 3 * 60 * 1000)
		await db
			.updateTable('SendClaim')
			.set({ claimedAt })
			.where('key', '=', claim.key)
			.execute()
		const sentAt = new Date(claimedAt.getTime() + 30_000)
		const twilioSentAt = new Date(sentAt.toUTCString())
		listMessages = [
			{
				sid: 'SM-reconciled',
				body: messageContent,
				date_created: sentAt.toUTCString(),
			},
		]

		await sendNextTexts()
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select(['status', 'twilioSid'])
				.where('key', '=', claim.key)
				.executeTakeFirstOrThrow(),
		).toEqual({ status: 'sent', twilioSid: 'SM-reconciled' })
		expect(
			await db
				.selectFrom('Message')
				.select('sentAt')
				.where('id', '=', messageId)
				.executeTakeFirstOrThrow(),
		).toEqual({ sentAt: twilioSentAt })
		expect(
			await db
				.selectFrom('Recipient')
				.select('lastSentAt')
				.where('id', '=', recipientId)
				.executeTakeFirstOrThrow(),
		).toEqual({ lastSentAt: twilioSentAt })
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('keeps an ambiguous send pending when Twilio has no match', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch({
		post: async () => {
			throw new Error('Simulated Twilio response loss')
		},
		get: async () => twilioMessageList([]),
	})
	try {
		const { recipientId } = await createDueRecipient()
		await expect(sendNextTexts()).rejects.toThrow()
		const claim = await db
			.selectFrom('SendClaim')
			.selectAll()
			.where('recipientId', '=', recipientId)
			.executeTakeFirstOrThrow()
		const claimedAt = new Date(Date.now() - 3 * 60 * 1000)
		await db
			.updateTable('SendClaim')
			.set({ claimedAt })
			.where('key', '=', claim.key)
			.execute()
		consoleError.mockImplementation(() => {})

		await sendNextTexts()
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select('status')
				.where('recipientId', '=', recipientId)
				.where('key', '=', claim.key)
				.executeTakeFirstOrThrow(),
		).toEqual({ status: 'pending' })
		await db
			.updateTable('SendClaim')
			.set({ claimedAt: new Date() })
			.where('key', '=', claim.key)
			.execute()
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('a Twilio 4xx failure blocks future posts for that claim', async () => {
	const restoreKodyBuild = enableNodeSmsForTest()
	const twilio = stubTwilioFetch({
		post: async () => new Response('request rejected', { status: 400 }),
	})
	try {
		const { recipientId } = await createDueRecipient()
		await sendNextTexts()
		await sendNextTexts()
		expect(twilio.postCount).toBe(1)
		expect(
			await db
				.selectFrom('SendClaim')
				.select(['status', 'error'])
				.where('recipientId', '=', recipientId)
				.execute(),
		).toEqual([{ status: 'failed', error: 'http_400' }])
	} finally {
		twilio.fetchSpy.mockRestore()
		restoreKodyBuild()
	}
})

test('a Kody dry run creates no claims or state changes', async () => {
	const { recipientId, messageId } = await createDueRecipient()
	const recipientBefore = await db
		.selectFrom('Recipient')
		.select(['prevScheduledAt', 'nextScheduledAt', 'lastSentAt', 'updatedAt'])
		.where('id', '=', recipientId)
		.executeTakeFirstOrThrow()
	const messageBefore = await db
		.selectFrom('Message')
		.select(['sentAt', 'twilioId', 'updatedAt'])
		.where('id', '=', messageId)
		.executeTakeFirstOrThrow()
	const previousKodyBuild = process.env.KODY_BUILD
	const previousSmsLive = process.env.SMS_LIVE
	process.env.KODY_BUILD = 'true'
	delete process.env.SMS_LIVE
	const twilio = stubTwilioFetch()
	try {
		await sendNextTexts()
		expect(twilio.postCount).toBe(0)
		expect(twilio.fetchSpy).not.toHaveBeenCalled()
		expect(
			await db
				.selectFrom('SendClaim')
				.select('key')
				.where('recipientId', '=', recipientId)
				.execute(),
		).toHaveLength(0)
		expect(
			await db
				.selectFrom('Recipient')
				.select([
					'prevScheduledAt',
					'nextScheduledAt',
					'lastSentAt',
					'updatedAt',
				])
				.where('id', '=', recipientId)
				.executeTakeFirstOrThrow(),
		).toEqual(recipientBefore)
		expect(
			await db
				.selectFrom('Message')
				.select(['sentAt', 'twilioId', 'updatedAt'])
				.where('id', '=', messageId)
				.executeTakeFirstOrThrow(),
		).toEqual(messageBefore)
	} finally {
		twilio.fetchSpy.mockRestore()
		await db
			.updateTable('Recipient')
			.set({ disabled: true })
			.where('id', '=', recipientId)
			.execute()
		if (previousKodyBuild === undefined) delete process.env.KODY_BUILD
		else process.env.KODY_BUILD = previousKodyBuild
		if (previousSmsLive === undefined) delete process.env.SMS_LIVE
		else process.env.SMS_LIVE = previousSmsLive
	}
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
