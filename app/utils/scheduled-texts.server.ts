import { CronParseError, getScheduleWindow } from './cron.server.ts'
import { db } from './db.server.ts'
import { reconcilePendingClaims } from './send-claims.server.ts'
import { isSmsLive } from './sms-guard.server.ts'
import { sendReminderToRecipient, sendTextToRecipient } from './text.server.ts'

const lookAheadMs = 30 * 60_000
const lateWindowMs = 10 * 60_000

export type ScheduledText = {
	recipientId: string
	messageId: string | null
	scheduledAt: string
}

export type ScheduledTextWorkflow = {
	exportName: './scheduled-text'
	idempotencyKey: string
	runAt: string
	params: ScheduledText
	safeToRepeat: true
}

function eligibleRecipients() {
	return db
		.selectFrom('Recipient')
		.innerJoin('User', 'User.id', 'Recipient.userId')
		.select([
			'Recipient.id',
			'Recipient.name',
			'Recipient.phoneNumber',
			'Recipient.scheduleCron',
			'Recipient.timeZone',
			'Recipient.lastSentAt',
			'Recipient.lastRemindedAt',
			'User.name as userName',
			'User.phoneNumber as userPhoneNumber',
		])
		.where('Recipient.verified', '=', true)
		.where('Recipient.disabled', '=', false)
		.where('User.stripeId', 'is not', null)
}

async function headMessage(recipientId: string) {
	return db
		.selectFrom('Message')
		.select(['id', 'updatedAt'])
		.where('recipientId', '=', recipientId)
		.where('sentAt', 'is', null)
		.orderBy('order')
		.orderBy('id')
		.executeTakeFirst()
}

function windowFor(
	recipient: { scheduleCron: string; timeZone: string },
	now: Date,
) {
	try {
		return getScheduleWindow(
			recipient.scheduleCron,
			recipient.timeZone,
			new Date(now.getTime() + 1),
		)
	} catch (error) {
		if (!(error instanceof CronParseError)) throw error
		return null
	}
}

export async function enqueueScheduledTexts(
	create: (input: ScheduledTextWorkflow) => Promise<unknown>,
	{
		now = new Date(),
		recipientId,
		userId,
	}: { now?: Date; recipientId?: string; userId?: string } = {},
) {
	if (!isSmsLive()) return { submitted: 0, failed: 0 }
	if (!recipientId && !userId) await reconcilePendingClaims()

	let submitted = 0
	let failed = 0
	let cursor: string | undefined
	for (;;) {
		let query = eligibleRecipients().orderBy('Recipient.id').limit(100)
		if (recipientId) query = query.where('Recipient.id', '=', recipientId)
		if (userId) query = query.where('Recipient.userId', '=', userId)
		if (cursor) query = query.where('Recipient.id', '>', cursor)
		const recipients = await query.execute()
		for (const recipient of recipients) {
			const window = windowFor(recipient, now)
			if (!window) continue
			const { prevScheduledAt, nextScheduledAt } = window
			const previousInRange =
				now.getTime() - prevScheduledAt.getTime() <= lateWindowMs

			const message = await headMessage(recipient.id)
			const due =
				message &&
				previousInRange &&
				message.updatedAt < prevScheduledAt &&
				(!recipient.lastSentAt || recipient.lastSentAt < prevScheduledAt)

			let slot = due ? prevScheduledAt : nextScheduledAt
			if (
				!message &&
				recipient.lastRemindedAt &&
				recipient.lastRemindedAt >= prevScheduledAt
			) {
				const following = windowFor(recipient, nextScheduledAt)
				if (!following) continue
				slot = following.nextScheduledAt
			}

			const params = {
				recipientId: recipient.id,
				messageId: message?.id ?? null,
				scheduledAt: slot.toISOString(),
			}
			const runAt = message
				? new Date(Math.max(slot.getTime(), now.getTime()))
				: new Date(Math.max(slot.getTime() - lookAheadMs, now.getTime()))
			try {
				await create({
					exportName: './scheduled-text',
					idempotencyKey: JSON.stringify([
						'gratitext:scheduled-text:v1',
						recipient.id,
						params.messageId,
						params.scheduledAt,
					]),
					runAt: runAt.toISOString(),
					params,
					safeToRepeat: true,
				})
				submitted++
			} catch {
				console.error('Could not enqueue GratiText scheduled text', params)
				failed++
			}
		}
		if (recipients.length < 100) return { submitted, failed }
		cursor = recipients.at(-1)?.id
	}
}

export async function runScheduledText(
	input: ScheduledText,
	now = new Date(),
	{
		scheduleNext,
	}: { scheduleNext?: (input: ScheduledTextWorkflow) => Promise<unknown> } = {},
) {
	if (!isSmsLive()) return { status: 'disabled' }
	const slot = new Date(input.scheduledAt)
	if (!Number.isFinite(slot.getTime())) return { status: 'stale' }

	async function ensureNext(advancePastSlot: boolean) {
		if (!scheduleNext) return
		const nextNow = advancePastSlot
			? new Date(Math.max(now.getTime(), slot.getTime()))
			: now
		const scheduled = await enqueueScheduledTexts(scheduleNext, {
			now: nextNow,
			recipientId: input.recipientId,
		})
		if (scheduled.failed) {
			throw new Error(
				`Could not schedule next GratiText workflow for recipient ${input.recipientId}`,
			)
		}
	}

	// Resolve uncertain sends before even considering a new claim, including after
	// a schedule change. An empty Twilio lookup is not permission to resend.
	await reconcilePendingClaims(input.recipientId)
	const pendingClaim = () =>
		db
			.selectFrom('SendClaim')
			.select('key')
			.where('recipientId', '=', input.recipientId)
			.where('status', '=', 'pending')
			.executeTakeFirst()
	if (await pendingClaim()) {
		await ensureNext(true)
		return { status: 'pending-reconciliation' }
	}

	async function readCurrent() {
		const recipient = await eligibleRecipients()
			.where('Recipient.id', '=', input.recipientId)
			.executeTakeFirst()
		if (!recipient) return
		const window = windowFor(recipient, now)
		if (!window) return
		const message = await headMessage(recipient.id)
		if ((message?.id ?? null) !== input.messageId) return
		if (message) {
			if (
				slot.getTime() !== window.prevScheduledAt.getTime() ||
				now.getTime() - slot.getTime() > lateWindowMs ||
				message.updatedAt >= slot ||
				(recipient.lastSentAt && recipient.lastSentAt >= slot)
			)
				return
		} else if (
			slot.getTime() !== window.nextScheduledAt.getTime() ||
			slot.getTime() - now.getTime() > lookAheadMs ||
			(recipient.lastRemindedAt &&
				recipient.lastRemindedAt >= window.prevScheduledAt)
		)
			return
		return recipient
	}

	const recipient = await readCurrent()
	if (!recipient) {
		await ensureNext(false)
		return { status: 'stale' }
	}
	const isCurrent = async (phoneNumber: string) => {
		const current = await readCurrent()
		return (
			phoneNumber ===
			(input.messageId ? current?.phoneNumber : current?.userPhoneNumber)
		)
	}
	const result = input.messageId
		? await sendTextToRecipient({
				recipientId: recipient.id,
				messageId: input.messageId,
				scheduledAt: slot,
				isCurrent,
			})
		: await sendReminderToRecipient({
				recipientId: recipient.id,
				scheduledAt: slot,
				to: recipient.userPhoneNumber,
				message: `Hello ${recipient.userName}, you forgot to set up a message for ${recipient.name} and the sending time is coming up.\n\nAdd a thoughtful personal message here: https://www.gratitext.app/recipients/${recipient.id}`,
				isCurrent,
			})
	await ensureNext(true)
	if (result.status === 'error' && (await pendingClaim())) {
		return { status: 'pending-reconciliation' }
	}
	return { status: result.status }
}
