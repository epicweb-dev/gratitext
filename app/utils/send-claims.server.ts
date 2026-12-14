import { sql, type Compilable } from 'kysely'
import { fetchTwilio } from './credential-fetch.server.ts'
import { getScheduleWindow } from './cron.server.ts'
import { batch, db } from './db.server.ts'
import {
	NEXT_SCHEDULE_SENTINEL_DATE,
	PREV_SCHEDULE_SENTINEL_DATE,
} from './schedule-constants.server.ts'
import { isSmsLive } from './sms-guard.server.ts'

type SendClaimKind = 'message' | 'reminder'

async function sha256hex(value: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(value),
	)
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

export async function createMessageSendClaim({
	messageId,
	recipientId,
	scheduledAt,
	scheduledDestination,
}: {
	messageId: string
	recipientId: string
	scheduledAt: Date
	scheduledDestination?: string
}) {
	return createSendClaim({
		key: await sha256hex(
			`message|${messageId}|${recipientId}|${scheduledAt.toISOString()}`,
		),
		kind: 'message',
		messageId,
		recipientId,
		scheduledAt,
		scheduledDestination,
	})
}

export async function createReminderSendClaim({
	recipientId,
	scheduledAt,
	scheduledDestination,
}: {
	recipientId: string
	scheduledAt: Date
	scheduledDestination?: string
}) {
	return createSendClaim({
		key: await sha256hex(
			`reminder|${recipientId}|${scheduledAt.toISOString()}`,
		),
		kind: 'reminder',
		messageId: null,
		recipientId,
		scheduledAt,
		scheduledDestination,
	})
}

async function createSendClaim({
	key,
	kind,
	messageId,
	recipientId,
	scheduledAt,
	scheduledDestination,
}: {
	key: string
	kind: SendClaimKind
	messageId: string | null
	recipientId: string
	scheduledAt: Date
	scheduledDestination?: string
}) {
	const claimedAt = new Date()
	if (scheduledDestination !== undefined) {
		const result = await sql<{ key: string }>`
			INSERT INTO "SendClaim" ("key", "kind", "messageId", "recipientId", "scheduledAt", "status", "claimedAt")
			SELECT ${key}, ${kind}, ${messageId}, ${recipientId}, ${scheduledAt}, 'pending', ${claimedAt}
			FROM "Recipient" AS r JOIN "User" AS u ON u."id" = r."userId"
			WHERE r."id" = ${recipientId} AND r."verified" = 1 AND r."disabled" = 0
				AND u."stripeId" IS NOT NULL
				AND (CASE WHEN ${messageId} IS NULL THEN u."phoneNumber" ELSE r."phoneNumber" END) = ${scheduledDestination}
				AND NOT EXISTS (SELECT 1 FROM "OptOut" WHERE "phoneNumber" = ${scheduledDestination})
				AND NOT EXISTS (SELECT 1 FROM "SendClaim" WHERE "recipientId" = r."id" AND "status" = 'pending')
				AND (${messageId} IS NULL OR r."lastSentAt" IS NULL OR r."lastSentAt" < ${scheduledAt})
				AND ${messageId} IS (
					SELECT "id" FROM "Message"
					WHERE "recipientId" = r."id" AND "sentAt" IS NULL
					ORDER BY "order", "id" LIMIT 1
				)
				AND (${messageId} IS NULL OR EXISTS (
					SELECT 1 FROM "Message" WHERE "id" = ${messageId} AND "updatedAt" < ${scheduledAt}
				))
			ON CONFLICT DO NOTHING RETURNING "key"
		`.execute(db)
		return result.rows.length ? { key, claimedAt } : null
	}
	const result = await db
		.insertInto('SendClaim')
		.values({
			key,
			kind,
			messageId,
			recipientId,
			scheduledAt,
			status: 'pending',
			twilioSid: null,
			error: null,
			claimedAt,
			sentAt: null,
		})
		.onConflict((conflict) => conflict.doNothing())
		.returning('key')
		.executeTakeFirst()

	return result ? { key, claimedAt } : null
}

export async function failSendClaim(key: string, error: string) {
	const safeError = error.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
	await db
		.updateTable('SendClaim')
		.set({ status: 'failed', error: safeError })
		.where('key', '=', key)
		.where('status', '=', 'pending')
		.execute()
}

export async function markMessageClaimSent({
	key,
	messageId,
	recipientId,
	twilioSid,
	sentAt,
}: {
	key: string
	messageId: string
	recipientId: string
	twilioSid: string
	sentAt: Date
}) {
	const recipient = await db
		.selectFrom('Recipient')
		.select(['scheduleCron', 'timeZone'])
		.where('id', '=', recipientId)
		.executeTakeFirst()

	let scheduleData: {
		prevScheduledAt: Date
		nextScheduledAt: Date
	} | null = null
	if (recipient) {
		try {
			scheduleData = getScheduleWindow(
				recipient.scheduleCron,
				recipient.timeZone,
				sentAt,
			)
		} catch {
			scheduleData = {
				prevScheduledAt: PREV_SCHEDULE_SENTINEL_DATE,
				nextScheduledAt: NEXT_SCHEDULE_SENTINEL_DATE,
			}
		}
	}

	const queries: Compilable<unknown>[] = [
		db
			.updateTable('SendClaim')
			.set({ status: 'sent', twilioSid, sentAt, error: null })
			.where('key', '=', key),
		db
			.updateTable('Message')
			.set({ sentAt, twilioId: twilioSid, updatedAt: sentAt })
			.where('id', '=', messageId),
	]
	if (scheduleData) {
		queries.push(
			db
				.updateTable('Recipient')
				.set({
					lastSentAt: sentAt,
					prevScheduledAt: scheduleData.prevScheduledAt,
					nextScheduledAt: scheduleData.nextScheduledAt,
					updatedAt: sentAt,
				})
				.where('id', '=', recipientId),
		)
	}

	await batch(queries)
}

export async function markReminderClaimSent({
	key,
	recipientId,
	twilioSid,
	sentAt,
}: {
	key: string
	recipientId: string
	twilioSid: string
	sentAt: Date
}) {
	await batch([
		db
			.updateTable('SendClaim')
			.set({ status: 'sent', twilioSid, sentAt, error: null })
			.where('key', '=', key),
		db
			.updateTable('Recipient')
			.set({ lastRemindedAt: sentAt, updatedAt: sentAt })
			.where('id', '=', recipientId),
	])
}

export async function reconcilePendingClaims(recipientId?: string) {
	const reconciledRecipientIds = new Set<string>()
	const cutoff = new Date(Date.now() - 2 * 60 * 1000)
	let query = db
		.selectFrom('SendClaim')
		.selectAll()
		.where('status', '=', 'pending')
		.where('claimedAt', '<=', cutoff)
		.orderBy('claimedAt', 'asc')
		.limit(50)
	if (recipientId) query = query.where('recipientId', '=', recipientId)
	const claims = await query.execute()

	for (const claim of claims) {
		if (!isSmsLive()) {
			logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
			continue
		}

		try {
			const recipient = await db
				.selectFrom('Recipient')
				.innerJoin('User', 'User.id', 'Recipient.userId')
				.select([
					'Recipient.name as recipientName',
					'Recipient.phoneNumber as recipientPhoneNumber',
					'User.name as userName',
					'User.phoneNumber as userPhoneNumber',
				])
				.where('Recipient.id', '=', claim.recipientId)
				.executeTakeFirst()
			const sourceNumber = await db
				.selectFrom('SourceNumber')
				.select('phoneNumber')
				.executeTakeFirst()
			if (!recipient || !sourceNumber) {
				logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
				continue
			}

			let to: string
			let body: string
			if (claim.kind === 'message' && claim.messageId) {
				const message = await db
					.selectFrom('Message')
					.select('content')
					.where('id', '=', claim.messageId)
					.executeTakeFirst()
				if (!message) {
					logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
					continue
				}
				to = recipient.recipientPhoneNumber
				body = message.content
			} else if (claim.kind === 'reminder') {
				to = recipient.userPhoneNumber
				body = `Hello ${recipient.userName}, you forgot to set up a message for ${recipient.recipientName} and the sending time is coming up.\n\nAdd a thoughtful personal message here: https://www.gratitext.app/recipients/${claim.recipientId}`
			} else {
				logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
				continue
			}

			const params = new URLSearchParams({
				To: to,
				From: sourceNumber.phoneNumber,
				'DateSent>=': claim.claimedAt.toISOString().slice(0, 10),
			})
			const response = await fetchTwilio(
				`https://api.twilio.com/2010-04-01/Accounts/${requireTwilioSid()}/Messages.json?${params}`,
				{ method: 'GET' },
			)
			if (!response.ok) {
				logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
				continue
			}

			const messages = getTwilioMessages(await response.json())
			const claimedAt = claim.claimedAt.getTime()
			const matches = messages?.filter((message) => {
				const createdAt = new Date(message.date_created)
				return (
					message.body === body &&
					!Number.isNaN(createdAt.getTime()) &&
					createdAt.getTime() >= Math.floor(claimedAt / 1_000) * 1_000 &&
					createdAt.getTime() <= claimedAt + 2 * 60_000
				)
			})
			const match = matches?.length === 1 ? matches[0] : undefined
			if (!match) {
				logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
				continue
			}
			const alreadyRecorded = await db
				.selectFrom('SendClaim')
				.select('key')
				.where('twilioSid', '=', match.sid)
				.where('key', '!=', claim.key)
				.executeTakeFirst()
			if (alreadyRecorded) continue

			const sentAt = new Date(match.date_created)
			if (claim.kind === 'message' && claim.messageId) {
				await markMessageClaimSent({
					key: claim.key,
					messageId: claim.messageId,
					recipientId: claim.recipientId,
					twilioSid: match.sid,
					sentAt,
				})
			} else {
				await markReminderClaimSent({
					key: claim.key,
					recipientId: claim.recipientId,
					twilioSid: match.sid,
					sentAt,
				})
			}
			reconciledRecipientIds.add(claim.recipientId)
		} catch {
			logPendingClaim(claim.key, claim.recipientId, claim.claimedAt)
		}
	}
	return reconciledRecipientIds
}

function requireTwilioSid() {
	const value = process.env.TWILIO_SID
	if (!value) throw new Error('TWILIO_SID is required to reconcile SMS sends.')
	return value
}

function getTwilioMessages(value: unknown) {
	if (!value || typeof value !== 'object') return null
	const messages = (value as { messages?: unknown }).messages
	if (!Array.isArray(messages)) return null
	return messages.filter(
		(
			message,
		): message is { sid: string; body: string; date_created: string } => {
			if (!message || typeof message !== 'object') return false
			const data = message as Record<string, unknown>
			return (
				typeof data.sid === 'string' &&
				typeof data.body === 'string' &&
				typeof data.date_created === 'string'
			)
		},
	)
}

function logPendingClaim(key: string, recipientId: string, claimedAt: Date) {
	console.error('Pending SMS send claim could not be reconciled', {
		key,
		recipientId,
		ageMinutes: Math.floor((Date.now() - claimedAt.getTime()) / 60_000),
	})
}
