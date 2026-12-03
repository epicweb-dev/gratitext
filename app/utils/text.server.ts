import { z } from 'zod'
import { getScheduleWindow } from './cron.server.ts'
import { batch, db } from './db.server.ts'
import {
	NEXT_SCHEDULE_SENTINEL_DATE,
	PREV_SCHEDULE_SENTINEL_DATE,
} from './schedule-constants.server.ts'
import { getCustomerProducts } from './stripe.server.ts'
import { fetchTwilio } from './credential-fetch.server.ts'

function requireTwilioSid() {
	const value = process.env.TWILIO_SID
	if (!value) throw new Error('TWILIO_SID is required to send SMS.')
	return value
}

const TwilioResponseSchema = z.union([
	z.object({
		sid: z.string(),
		status: z.enum([
			'queued',
			'sending',
			'sent',
			'delivered',
			'receiving',
			'received',
			'accepted',
			'scheduled',
			'read',
			'partially_delivered',
			'canceled',
		]),
		error_code: z.null(),
		error_message: z.null(),
	}),
	z.object({
		sid: z.string(),
		status: z.enum(['failed', 'undelivered']),
		error_code: z.number(),
		error_message: z.string(),
	}),
])

export async function sendTextToRecipient({
	recipientId,
	messageId,
}: {
	recipientId: string
	messageId: string
}): ReturnType<typeof sendText> {
	const recipient = await db
		.selectFrom('Recipient')
		.innerJoin('User', 'User.id', 'Recipient.userId')
		.select([
			'Recipient.phoneNumber',
			'Recipient.verified',
			'Recipient.scheduleCron',
			'Recipient.timeZone',
			'User.id as userId',
			'User.stripeId',
		])
		.where('Recipient.id', '=', recipientId)
		.executeTakeFirst()
	if (!recipient) {
		return { status: 'error', error: 'Recipient not found' }
	}
	if (!recipient.verified) {
		return { status: 'error', error: 'Recipient not verified' }
	}
	if (!recipient.stripeId) {
		return { status: 'error', error: 'User not subscribed' }
	}
	const { products, cancelAt } = await getCustomerProducts(recipient.stripeId)
	if (cancelAt && cancelAt < new Date().getTime()) {
		return { status: 'error', error: 'Subscription expired' }
	}
	const messageCount = await db
		.selectFrom('Message')
		.innerJoin('Recipient', 'Recipient.id', 'Message.recipientId')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.where('Recipient.userId', '=', recipient.userId)
		.where('Message.sentAt', '>=', new Date(Date.now() - 1000 * 60 * 60 * 23))
		.executeTakeFirstOrThrow()
	const messageCountInLastTwentyThreeHours = Number(messageCount.count)

	const isPremium = products.includes('premium')
	const limit = isPremium ? 10 : 1
	if (messageCountInLastTwentyThreeHours >= limit) {
		return {
			status: 'error',
			error: isPremium
				? `You have reached the premium limit of ${limit} in 24 hours.`
				: `You have reached the basic limit of ${limit} in 24 hours (upgrade for more).`,
		}
	}

	const message = await db
		.selectFrom('Message')
		.select('content')
		.where('id', '=', messageId)
		.executeTakeFirst()
	if (!message) {
		return { status: 'error', error: 'Message not found' }
	}

	const result = await sendText({
		to: recipient.phoneNumber,
		message: message.content,
	})
	if (result.status === 'success') {
		const sentAt = new Date()
		let scheduleData: { prevScheduledAt: Date; nextScheduledAt: Date }
		try {
			scheduleData = getScheduleWindow(
				recipient.scheduleCron,
				recipient.timeZone,
				sentAt,
			)
		} catch {
			// Use sentinel dates when schedule can't be computed
			scheduleData = {
				prevScheduledAt: PREV_SCHEDULE_SENTINEL_DATE,
				nextScheduledAt: NEXT_SCHEDULE_SENTINEL_DATE,
			}
		}

		// Update denormalized fields on Recipient for cron query performance.
		// lastSentAt is equivalent to MAX(Message.sentAt) but stored directly to avoid
		// slow JOIN + GROUP BY aggregation. See prisma/sql/getrecipientsforcron.sql
		await batch([
			db
				.updateTable('Message')
				.set({ sentAt, twilioId: result.data.sid, updatedAt: sentAt })
				.where('id', '=', messageId),
			db
				.updateTable('Recipient')
				.set({
					lastSentAt: sentAt,
					prevScheduledAt: scheduleData.prevScheduledAt,
					nextScheduledAt: scheduleData.nextScheduledAt,
					updatedAt: sentAt,
				})
				.where('id', '=', recipientId),
		])
	}
	return result
}

export async function sendText({
	to,
	message,
}: {
	to: string
	message: string
}): Promise<
	| { status: 'success'; data: z.infer<typeof TwilioResponseSchema> }
	| { status: 'error'; error: string }
> {
	const optOut = await db
		.selectFrom('OptOut')
		.select('id')
		.where('phoneNumber', '=', to)
		.executeTakeFirst()
	if (optOut) {
		return {
			status: 'error',
			error: 'The destination phone number has opted out of all text messages',
		}
	}

	// TODO: maybe we'll have more of these in the future?
	const sourceNumber = await db
		.selectFrom('SourceNumber')
		.select('phoneNumber')
		.executeTakeFirst()

	if (!sourceNumber) {
		return { status: 'error', error: 'No source number found' }
	}

	const params = new URLSearchParams({
		To: to,
		From: sourceNumber.phoneNumber,
		Body: message,
	})
	const response = await fetchTwilio(
		`https://api.twilio.com/2010-04-01/Accounts/${requireTwilioSid()}/Messages.json`,
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: params.toString(),
		},
	)
	if (!response.ok) {
		return { status: 'error', error: await response.text() }
	}
	const json = await response.json()
	const parsed = TwilioResponseSchema.safeParse(json)
	if (parsed.success) {
		const { data } = parsed
		if (data.error_code) {
			return { status: 'error', error: data.error_message }
		} else {
			return { status: 'success', data }
		}
	} else {
		return { status: 'error', error: parsed.error.message }
	}
}
