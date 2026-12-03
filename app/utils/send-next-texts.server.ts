import { getRecipientsForCron } from './cron-query.server.ts'
import { getScheduleWindow } from './cron.server.ts'
import { db } from './db.server.ts'
import {
	NEXT_SCHEDULE_SENTINEL_DATE,
	PREV_SCHEDULE_SENTINEL_DATE,
} from './schedule-constants.server.ts'
import { reconcilePendingClaims } from './send-claims.server.ts'
import { isSmsLive, logSmsDryRun } from './sms-guard.server.ts'
import {
	sendReminderToRecipient,
	sendTextToRecipient,
} from './text.server.ts'

const maxSmsSendsPerRun = 200

export async function sendNextTexts() {
	const reconciledRecipientIds = await reconcilePendingClaims()
	const now = new Date()
	const smsLive = isSmsLive()
	const reminderWindowMs = 1000 * 60 * 30
	const reminderCutoff = new Date(now.getTime() + reminderWindowMs)

	// Optimized SQL query that:
	// 1. Uses INNER JOIN (we filter by User.stripeId, so LEFT JOIN is unnecessary)
	// 2. Uses the composite index on (verified, disabled, nextScheduledAt, userId)
	// 3. Handles both regular scheduled recipients and those with sentinel dates
	// Note: NEXT_SCHEDULE_SENTINEL_DATE (9999-12-31) will always be > reminderCutoff,
	// so recipients with invalid schedules won't be included
	const formattedRecipients = (await getRecipientsForCron(reminderCutoff)).map(
		(recipient) => ({
			...recipient,
			user: {
				phoneNumber: recipient.userPhoneNumber,
				name: recipient.userName,
			},
		}),
	)

	if (!formattedRecipients.length) return

	let dueSentCount = 0
	let reminderSentCount = 0
	let smsAttemptCount = 0
	let deferredRecipientCount = 0
	for (const [recipientIndex, recipient] of formattedRecipients.entries()) {
		if (reconciledRecipientIds.has(recipient.id)) continue
		if (smsLive && smsAttemptCount >= maxSmsSendsPerRun) {
			deferredRecipientCount = formattedRecipients
				.slice(recipientIndex)
				.filter(
					(candidate) => !reconciledRecipientIds.has(candidate.id),
				).length
			break
		}
		let scheduleWindow: {
			prevScheduledAt: Date
			nextScheduledAt: Date
		}
		if (
			recipient.prevScheduledAt &&
			recipient.nextScheduledAt &&
			recipient.nextScheduledAt > now &&
			recipient.nextScheduledAt.getTime() !==
				NEXT_SCHEDULE_SENTINEL_DATE.getTime()
		) {
			scheduleWindow = {
				prevScheduledAt: recipient.prevScheduledAt,
				nextScheduledAt: recipient.nextScheduledAt,
			}
		} else {
			try {
				scheduleWindow = getScheduleWindow(
					recipient.scheduleCron,
					recipient.timeZone,
					now,
				)
			} catch (error) {
				console.error(
					`Invalid cron string "${recipient.scheduleCron}" for recipient ${recipient.id}:`,
					error instanceof Error ? error.message : error,
				)
				// Update with sentinel dates to prevent repeated processing
				if (smsLive) {
					await db
						.updateTable('Recipient')
						.set({
							prevScheduledAt: PREV_SCHEDULE_SENTINEL_DATE,
							nextScheduledAt: NEXT_SCHEDULE_SENTINEL_DATE,
							updatedAt: new Date(),
						})
						.where('id', '=', recipient.id)
						.execute()
				}
				continue
			}
		}

		const { prevScheduledAt, nextScheduledAt } = scheduleWindow
		const shouldUpdateSchedule =
			!recipient.prevScheduledAt ||
			!recipient.nextScheduledAt ||
			recipient.prevScheduledAt.getTime() !== prevScheduledAt.getTime() ||
			recipient.nextScheduledAt.getTime() !== nextScheduledAt.getTime()

		if (smsLive && shouldUpdateSchedule) {
			await db
				.updateTable('Recipient')
				.set({ prevScheduledAt, nextScheduledAt, updatedAt: new Date() })
				.where('id', '=', recipient.id)
				.execute()
		}

		const lastSent = new Date(recipient.lastSentAt ?? 0)
		const nextIsSoon =
			nextScheduledAt.getTime() - now.getTime() < reminderWindowMs
		const due = lastSent < prevScheduledAt
		const remind =
			nextIsSoon &&
			new Date(recipient.lastRemindedAt ?? 0).getTime() <
				prevScheduledAt.getTime()

		if (!due && !remind) continue

		const nextMessage = await db
			.selectFrom('Message')
			.select(['id', 'updatedAt'])
			.where('recipientId', '=', recipient.id)
			.where('sentAt', 'is', null)
			.orderBy('order')
			.executeTakeFirst()

		const overDueTimeMs = now.getTime() - prevScheduledAt.getTime()
		const tooLongOverdue = overDueTimeMs > 1000 * 60 * 10
		const nextMessageWasReady = nextMessage
			? nextMessage.updatedAt < prevScheduledAt
			: false
		const shouldSendDueText = Boolean(
			nextMessage && due && nextMessageWasReady && !tooLongOverdue,
		)

		if (!smsLive) {
			if (!nextMessage && remind) {
				logSmsDryRun({ recipientId: recipient.id })
			}
			if (shouldSendDueText && nextMessage) {
				logSmsDryRun({
					recipientId: recipient.id,
					messageId: nextMessage.id,
				})
			}
			continue
		}

		if (!nextMessage && remind) {
			smsAttemptCount++
			const reminderResult = await sendReminderToRecipient({
				recipientId: recipient.id,
				scheduledAt: nextScheduledAt,
				to: recipient.user.phoneNumber,
				// TODO: don't hardcode the domain somehow...
				message: `Hello ${recipient.user.name}, you forgot to set up a message for ${recipient.name} and the sending time is coming up.\n\nAdd a thoughtful personal message here: https://www.gratitext.app/recipients/${recipient.id}`,
			})
			if (reminderResult.status === 'success') {
				reminderSentCount++
			}
		}

		if (shouldSendDueText && nextMessage) {
			smsAttemptCount++
			const result = await sendTextToRecipient({
				recipientId: recipient.id,
				messageId: nextMessage.id,
				scheduledAt: prevScheduledAt,
			})
			if (result.status === 'success') dueSentCount++
		}
	}

	if (deferredRecipientCount) {
		console.info('Deferred recipients after per-run SMS send limit', {
			limit: maxSmsSendsPerRun,
			count: deferredRecipientCount,
		})
	}
	if (reminderSentCount) console.log(`Sent ${reminderSentCount} reminders`)
	if (dueSentCount) console.log(`Sent ${dueSentCount} due texts`)
}
