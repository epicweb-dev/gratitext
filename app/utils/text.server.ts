import { z } from 'zod'
import { fetchTwilio } from './credential-fetch.server.ts'
import { db } from './db.server.ts'
import {
	createMessageSendClaim,
	createReminderSendClaim,
	failSendClaim,
	markMessageClaimSent,
	markReminderClaimSent,
} from './send-claims.server.ts'
import {
	isSmsLive,
	logSmsDryRun,
	smsDisabledResult,
} from './sms-guard.server.ts'
import { getCustomerProducts } from './stripe.server.ts'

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
	scheduledAt,
	isCurrent,
}: {
	recipientId: string
	messageId: string
	scheduledAt?: Date
	isCurrent?: (phoneNumber: string) => Promise<boolean>
}): ReturnType<typeof sendText> {
	if (!isSmsLive()) {
		logSmsDryRun({ recipientId, messageId })
		return smsDisabledResult
	}

	const recipient = await db
		.selectFrom('Recipient')
		.innerJoin('User', 'User.id', 'Recipient.userId')
		.select([
			'Recipient.phoneNumber',
			'Recipient.verified',
			'Recipient.scheduleCron',
			'Recipient.timeZone',
			'Recipient.prevScheduledAt',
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
	const readMessage = () =>
		db
			.selectFrom('Message')
			.select(['content', 'sentAt'])
			.where('id', '=', messageId)
			.where('recipientId', '=', recipientId)
			.executeTakeFirst()
	let message = await readMessage()
	if (!message) {
		return { status: 'error', error: 'Message not found' }
	}
	if (message.sentAt) {
		return { status: 'error', error: 'Message already sent' }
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

	const sourceNumber = await getTextSourceNumber(recipient.phoneNumber)
	if (sourceNumber.status === 'error') return sourceNumber
	if (isCurrent) {
		if (!(await isCurrent(recipient.phoneNumber))) {
			return { status: 'error', error: 'Schedule no longer current' }
		}
		message = await readMessage()
		if (!message || message.sentAt) {
			return { status: 'error', error: 'Message no longer pending' }
		}
	}

	const claim = await createMessageSendClaim({
		messageId,
		recipientId,
		scheduledAt:
			scheduledAt ?? recipient.prevScheduledAt ?? new Date(),
		scheduledDestination: isCurrent ? recipient.phoneNumber : undefined,
	})
	if (!claim) {
		return { status: 'error', error: 'Message send already claimed' }
	}

	return sendClaimedText({
		key: claim.key,
		recipientId,
		messageId,
		to: recipient.phoneNumber,
		from: sourceNumber.phoneNumber,
		message: message.content,
	})
}

export async function sendReminderToRecipient({
	recipientId,
	scheduledAt,
	to,
	message,
	isCurrent,
}: {
	recipientId: string
	scheduledAt: Date
	to: string
	message: string
	isCurrent?: (phoneNumber: string) => Promise<boolean>
}): ReturnType<typeof sendText> {
	if (!isSmsLive()) {
		logSmsDryRun({ recipientId })
		return smsDisabledResult
	}

	const sourceNumber = await getTextSourceNumber(to)
	if (sourceNumber.status === 'error') return sourceNumber
	if (isCurrent && !(await isCurrent(to))) {
		return { status: 'error', error: 'Schedule no longer current' }
	}

	const claim = await createReminderSendClaim({
		recipientId,
		scheduledAt,
		scheduledDestination: isCurrent ? to : undefined,
	})
	if (!claim) {
		return { status: 'error', error: 'Reminder send already claimed' }
	}

	return sendClaimedText({
		key: claim.key,
		recipientId,
		messageId: null,
		to,
		from: sourceNumber.phoneNumber,
		message,
	})
}

export async function sendText({
	to,
	message,
	recipientId,
	messageId,
}: {
	to: string
	message: string
	recipientId?: string
	messageId?: string
}): Promise<
	| { status: 'success'; data: z.infer<typeof TwilioResponseSchema> }
	| { status: 'error'; error: string }
> {
	if (!isSmsLive()) {
		logSmsDryRun({ recipientId, messageId })
		return smsDisabledResult
	}

	const sourceNumber = await getTextSourceNumber(to)
	if (sourceNumber.status === 'error') return sourceNumber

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

async function getTextSourceNumber(to: string) {
	const optOut = await db
		.selectFrom('OptOut')
		.select('id')
		.where('phoneNumber', '=', to)
		.executeTakeFirst()
	if (optOut) {
		return {
			status: 'error',
			error: 'The destination phone number has opted out of all text messages',
		} as const
	}

	// TODO: maybe we'll have more of these in the future?
	const sourceNumber = await db
		.selectFrom('SourceNumber')
		.select('phoneNumber')
		.executeTakeFirst()

	if (!sourceNumber) {
		return { status: 'error', error: 'No source number found' } as const
	}

	return { status: 'success', phoneNumber: sourceNumber.phoneNumber } as const
}

export async function sendClaimedText({
	key,
	recipientId,
	messageId,
	to,
	from,
	message,
	postMessage,
}: {
	key: string
	recipientId: string
	messageId: string | null
	to: string
	from: string
	message: string
	postMessage?: (params: URLSearchParams) => Promise<Response>
}): ReturnType<typeof sendText> {
	const params = new URLSearchParams({
		To: to,
		From: from,
		Body: message,
	})
	const response = postMessage
		? await postMessage(params)
		: await fetchTwilio(
				`https://api.twilio.com/2010-04-01/Accounts/${requireTwilioSid()}/Messages.json`,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					body: params.toString(),
				},
			)
	if (response.status >= 400 && response.status < 500) {
		await failSendClaim(key, `http_${response.status}`)
		return { status: 'error', error: await response.text() }
	}
	if (response.status >= 500 || !response.ok) {
		console.error('Ambiguous Twilio send response; claim remains pending', {
			key,
			recipientId,
			status: response.status,
		})
		return {
			status: 'error',
			error: `Twilio returned HTTP ${response.status}; send claim remains pending.`,
		}
	}
	const json = await response.json()
	const data = TwilioResponseSchema.parse(json)
	const sentAt = new Date()
	if (messageId) {
		await markMessageClaimSent({
			key,
			messageId,
			recipientId,
			twilioSid: data.sid,
			sentAt,
		})
	} else {
		await markReminderClaimSent({
			key,
			recipientId,
			twilioSid: data.sid,
			sentAt,
		})
	}
	return { status: 'success', data }
}
