import { packageStorage } from 'kody:runtime'
import { db } from '../app/utils/db.server.ts'
import {
	createMessageSendClaim,
	createReminderSendClaim,
} from '../app/utils/send-claims.server.ts'
import { sendClaimedText } from '../app/utils/text.server.ts'
import { loadKodyConfig } from './env.ts'

const dryRunConfirmation = 'send-dry-run-no-sms'
const magicTestPhone = '+15005550006'
const messageScheduledAt = new Date('2026-01-01T09:00:00.000Z')
const reminderScheduledAt = new Date('2026-01-01T09:05:00.000Z')

type StepResult = {
	pass: boolean
	[key: string]: boolean | number | string | null
}

export default async function sendDryRun({
	confirm,
}: {
	confirm?: string
}) {
	if (confirm !== dryRunConfirmation) {
		throw new Error('Send dry run requires explicit confirmation.')
	}

	await loadKodyConfig()
	if (process.env.SMS_LIVE === 'true') {
		throw new Error('Send dry run is unavailable while SMS_LIVE is true.')
	}

	const suffix = crypto.randomUUID()
	const userId = `dryrun_${suffix}`
	const recipientId = `dryrun_${crypto.randomUUID()}`
	const messageIds = [
		`dryrun_${crypto.randomUUID()}`,
		`dryrun_${crypto.randomUUID()}`,
	]
	const messageContent = [
		`Dry-run fixture A ${suffix}`,
		`Dry-run fixture B ${suffix}`,
	]
	const now = new Date()
	const steps: Record<'A' | 'B' | 'C' | 'D' | 'E', StepResult> = {
		A: { pass: false },
		B: { pass: false },
		C: { pass: false },
		D: { pass: false },
		E: { pass: false },
	}
	let currentStep: keyof typeof steps = 'A'
	let stubCalls = 0
	let failure: string | null = null
	let cleanupRemaining = -1

	try {
		await db
			.insertInto('User')
			.values({
				id: userId,
				phoneNumber: magicTestPhone,
				username: userId,
				name: 'Kody send dry run',
				stripeId: null,
				createdAt: now,
				updatedAt: now,
			})
			.execute()
		await db
			.insertInto('Recipient')
			.values({
				id: recipientId,
				name: 'Kody send dry-run recipient',
				phoneNumber: magicTestPhone,
				verified: true,
				scheduleCron: '0 9 * * *',
				timeZone: 'UTC',
				prevScheduledAt: null,
				nextScheduledAt: null,
				lastRemindedAt: null,
				lastSentAt: null,
				disabled: false,
				userId,
				createdAt: now,
				updatedAt: now,
			})
			.execute()
		await db
			.insertInto('Message')
			.values(
				messageIds.map((id, index) => ({
					id,
					content: messageContent[index]!,
					sentAt: null,
					order: index,
					twilioId: null,
					recipientId,
					createdAt: now,
					updatedAt: now,
				})),
			)
			.execute()

		const postMessage = async () => {
			stubCalls++
			if (stubCalls === 2) return new Response(null, { status: 503 })
			return new Response(
				JSON.stringify({
					sid: `SMdryrun${stubCalls}`,
					status: 'queued',
					error_code: null,
					error_message: null,
				}),
				{
					status: 201,
					headers: { 'Content-Type': 'application/json' },
				},
			)
		}

		currentStep = 'A'
		const messageClaim = await createMessageSendClaim({
			messageId: messageIds[0]!,
			recipientId,
			scheduledAt: messageScheduledAt,
		})
		const pendingMessageClaim = messageClaim
			? await db
					.selectFrom('SendClaim')
					.select('status')
					.where('key', '=', messageClaim.key)
					.executeTakeFirst()
			: undefined
		const firstSend = messageClaim
			? await sendClaimedText({
					key: messageClaim.key,
					recipientId,
					messageId: messageIds[0]!,
					to: magicTestPhone,
					from: magicTestPhone,
					message: messageContent[0]!,
					postMessage,
				})
			: null
		const sentMessageClaim = messageClaim
			? await db
					.selectFrom('SendClaim')
					.select(['status', 'twilioSid'])
					.where('key', '=', messageClaim.key)
					.executeTakeFirst()
			: undefined
		const firstMessage = await db
			.selectFrom('Message')
			.select(['sentAt', 'twilioId'])
			.where('id', '=', messageIds[0]!)
			.executeTakeFirst()
		const sentRecipient = await db
			.selectFrom('Recipient')
			.select('lastSentAt')
			.where('id', '=', recipientId)
			.executeTakeFirst()
		steps.A = {
			pass:
				pendingMessageClaim?.status === 'pending' &&
				firstSend?.status === 'success' &&
				firstSend.data.sid === 'SMdryrun1' &&
				sentMessageClaim?.status === 'sent' &&
				sentMessageClaim.twilioSid === 'SMdryrun1' &&
				firstMessage !== undefined &&
				firstMessage.sentAt !== null &&
				firstMessage?.twilioId === 'SMdryrun1' &&
				sentRecipient !== undefined &&
				sentRecipient?.lastSentAt !== null,
			claimPending: pendingMessageClaim?.status === 'pending',
			sendSucceeded: firstSend?.status === 'success',
			claimSent: sentMessageClaim?.status === 'sent',
			messageSent:
				firstMessage !== undefined && firstMessage.sentAt !== null,
			recipientSent:
				sentRecipient !== undefined && sentRecipient.lastSentAt !== null,
		}
		if (!steps.A.pass) throw new Error('Step A invariant failed.')

		currentStep = 'B'
		const duplicateMessageClaim = await createMessageSendClaim({
			messageId: messageIds[0]!,
			recipientId,
			scheduledAt: messageScheduledAt,
		})
		steps.B = {
			pass: duplicateMessageClaim === null && stubCalls === 1,
			duplicateClaimRejected: duplicateMessageClaim === null,
			stubCalls: stubCalls,
		}
		if (!steps.B.pass) throw new Error('Step B invariant failed.')

		currentStep = 'C'
		const messageClaims = await Promise.all(
			Array.from({ length: 5 }, () =>
				createMessageSendClaim({
					messageId: messageIds[1]!,
					recipientId,
					scheduledAt: messageScheduledAt,
				}),
			),
		)
		const acquiredMessageClaim = messageClaims.find((claim) => claim !== null)
		steps.C = {
			pass: messageClaims.filter((claim) => claim !== null).length === 1,
			attempts: messageClaims.length,
			acquired: messageClaims.filter((claim) => claim !== null).length,
		}
		if (!steps.C.pass || !acquiredMessageClaim) {
			throw new Error('Step C invariant failed.')
		}

		currentStep = 'D'
		const failedSend = await sendClaimedText({
			key: acquiredMessageClaim.key,
			recipientId,
			messageId: messageIds[1]!,
			to: magicTestPhone,
			from: magicTestPhone,
			message: messageContent[1]!,
			postMessage,
		})
		const pendingFailedClaim = await db
			.selectFrom('SendClaim')
			.select('status')
			.where('key', '=', acquiredMessageClaim.key)
			.executeTakeFirst()
		const unsentMessage = await db
			.selectFrom('Message')
			.select('sentAt')
			.where('id', '=', messageIds[1]!)
			.executeTakeFirst()
		steps.D = {
			pass:
				failedSend?.status === 'error' &&
				pendingFailedClaim?.status === 'pending' &&
				unsentMessage?.sentAt === null,
			sendFailed: failedSend?.status === 'error',
			claimPending: pendingFailedClaim?.status === 'pending',
			messageUnsent: unsentMessage?.sentAt === null,
		}
		if (!steps.D.pass) throw new Error('Step D invariant failed.')

		currentStep = 'E'
		const reminderClaims = await Promise.all([
			createReminderSendClaim({ recipientId, scheduledAt: reminderScheduledAt }),
			createReminderSendClaim({ recipientId, scheduledAt: reminderScheduledAt }),
		])
		steps.E = {
			pass: reminderClaims.filter((claim) => claim !== null).length === 1,
			attempts: reminderClaims.length,
			acquired: reminderClaims.filter((claim) => claim !== null).length,
		}
		if (!steps.E.pass) throw new Error('Step E invariant failed.')
	} catch (error) {
		steps[currentStep] = {
			pass: false,
			error: error instanceof Error ? error.name : 'Error',
		}
		failure = currentStep
	} finally {
		try {
			const storage = packageStorage()
			await storage.sqlBatch([
				{
					query: 'DELETE FROM "_RoleToUser" WHERE "B" = ?',
					params: [userId],
				},
				{
					query: 'DELETE FROM "SendClaim" WHERE "recipientId" = ?',
					params: [recipientId],
				},
				{
					query: 'DELETE FROM "Message" WHERE "recipientId" = ?',
					params: [recipientId],
				},
				{
					query: 'DELETE FROM "Recipient" WHERE "id" = ?',
					params: [recipientId],
				},
				{
					query: 'DELETE FROM "User" WHERE "id" = ?',
					params: [userId],
				},
			])
			const counts = await storage.sqlBatch([
				{
					query:
						'SELECT COUNT(*) AS count FROM "SendClaim" WHERE "recipientId" = ?',
					params: [recipientId],
				},
				{
					query:
						'SELECT COUNT(*) AS count FROM "Message" WHERE "recipientId" = ?',
					params: [recipientId],
				},
				{
					query: 'SELECT COUNT(*) AS count FROM "Recipient" WHERE "id" = ?',
					params: [recipientId],
				},
				{
					query: 'SELECT COUNT(*) AS count FROM "User" WHERE "id" = ?',
					params: [userId],
				},
				{
					query: 'SELECT COUNT(*) AS count FROM "_RoleToUser" WHERE "B" = ?',
					params: [userId],
				},
			])
			cleanupRemaining = counts.reduce(
				(total, result) => total + Number(result.rows[0]?.count ?? 0),
				0,
			)
		} catch {
			failure ??= 'cleanup'
		}
	}

	const pass =
		failure === null &&
		cleanupRemaining === 0 &&
		Object.values(steps).every((step) => step.pass)
	return {
		steps,
		stubCalls,
		cleanup: { remaining: cleanupRemaining },
		pass,
	}
}
