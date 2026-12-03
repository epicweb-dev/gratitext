import '#tests/setup/setup-test-env.ts'
import { createId } from '@paralleldrive/cuid2'
import { expect, test } from 'bun:test'
import { db, storage } from './db.server.ts'
import { getRecipientsForCron } from './cron-query.server.ts'

test('cron query compares ISO-text schedule dates to ISO-text cutoffs', async () => {
	const now = new Date('2026-12-02T22:00:00.000Z')
	const cutoff = new Date('2026-12-02T22:30:00.000Z')
	const dueUserId = createId()
	const futureUserId = createId()
	const dueRecipientId = createId()

	for (const [userId, phoneNumber] of [
		[dueUserId, '+15555550001'],
		[futureUserId, '+15555550002'],
	] as const) {
		await db
			.insertInto('User')
			.values({
				id: userId,
				username: userId,
				name: null,
				phoneNumber,
				stripeId: 'sub_test',
				createdAt: now,
				updatedAt: now,
			})
			.execute()
	}

	await db
		.insertInto('Recipient')
		.values([
			{
				id: dueRecipientId,
				name: 'Due',
				phoneNumber: '+15555550003',
				verified: true,
				disabled: false,
				scheduleCron: '* * * * *',
				timeZone: 'UTC',
				nextScheduledAt: new Date('2026-12-02T22:20:00.000Z'),
				prevScheduledAt: null,
				lastRemindedAt: null,
				lastSentAt: null,
				userId: dueUserId,
				createdAt: now,
				updatedAt: now,
			},
			{
				id: createId(),
				name: 'Future',
				phoneNumber: '+15555550004',
				verified: true,
				disabled: false,
				scheduleCron: '* * * * *',
				timeZone: 'UTC',
				nextScheduledAt: new Date('2026-12-02T23:00:00.000Z'),
				prevScheduledAt: null,
				lastRemindedAt: null,
				lastSentAt: null,
				userId: futureUserId,
				createdAt: now,
				updatedAt: now,
			},
		])
		.execute()

	const storageType = await storage.sql(
		'SELECT typeof("nextScheduledAt") AS type FROM "Recipient" WHERE id = ?',
		[dueRecipientId],
	)
	expect(storageType.rows[0]?.type).toBe('text')
	const recipients = await getRecipientsForCron(cutoff)
	expect(recipients.map((recipient) => recipient.id)).toEqual([dueRecipientId])
})
