import { CompiledQuery } from 'kysely'
import { db } from './db.server.ts'

export type CronRecipient = {
	id: string
	name: string
	scheduleCron: string
	timeZone: string
	prevScheduledAt: Date | null
	nextScheduledAt: Date | null
	lastRemindedAt: Date | null
	lastSentAt: Date | null
	userPhoneNumber: string
	userName: string | null
}

const getRecipientsForCronSql = `
	SELECT
		r.id,
		r.name,
		r.scheduleCron,
		r.timeZone,
		r.prevScheduledAt,
		r.nextScheduledAt,
		r.lastRemindedAt,
		r.lastSentAt,
		u.phoneNumber AS userPhoneNumber,
		u.name AS userName
	FROM Recipient r
	INNER JOIN User u ON u.id = r.userId
	WHERE r.verified = 1
		AND r.disabled = 0
		AND u.stripeId IS NOT NULL
		AND r.nextScheduledAt <= ?
	ORDER BY r.nextScheduledAt ASC, r.id ASC
	LIMIT ? OFFSET ?
`

export async function getRecipientsForCron(reminderCutoff: Date) {
	const recipients: CronRecipient[] = []
	for (let offset = 0; ; offset += 500) {
		const result = await db.executeQuery<CronRecipient>(
			CompiledQuery.raw(getRecipientsForCronSql, [reminderCutoff, 500, offset]),
		)
		recipients.push(...result.rows)
		if (result.rows.length < 500) return recipients
	}
}
