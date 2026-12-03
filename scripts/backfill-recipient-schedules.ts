import 'dotenv/config'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { getScheduleWindow } from '#app/utils/cron.server.ts'
import { batch, db } from '#app/utils/db.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import {
	NEXT_SCHEDULE_SENTINEL_DATE,
	PREV_SCHEDULE_SENTINEL_DATE,
} from '#app/utils/schedule-constants.server.ts'

type BackfillOptions = {
	batchSize: number
	onlyMissing: boolean
}

function parseOptions(): BackfillOptions {
	const { values } = parseArgs({
		options: {
			'batch-size': { type: 'string' },
			'only-missing': { type: 'boolean' },
		},
		allowPositionals: true,
	})

	const batchSize = Number(values['batch-size'] ?? 200)
	return {
		batchSize:
			Number.isFinite(batchSize) && batchSize > 0
				? Math.min(Math.floor(batchSize), 1000)
				: 200,
		onlyMissing: values['only-missing'] ?? false,
	}
}

async function run() {
	const options = parseOptions()
	const start = performance.now()

	const lastSentRows: { recipientId: string; lastSentAt: Date | null }[] = []
	for (let offset = 0; ; offset += 500) {
		const page = await db
			.selectFrom('Message')
			.select(['recipientId', (eb) => eb.fn.max('sentAt').as('lastSentAt')])
			.where('sentAt', 'is not', null)
			.groupBy('recipientId')
			.orderBy('recipientId')
			.limit(500)
			.offset(offset)
			.execute()
		lastSentRows.push(...page)
		if (page.length < 500) break
	}
	const lastSentMap = new Map(
		lastSentRows.map((row) => [row.recipientId, row.lastSentAt ?? null]),
	)

	const totalResult = await db
		.selectFrom('Recipient')
		.select((eb) => eb.fn.countAll<number>().as('count'))
		.executeTakeFirstOrThrow()
	const total = Number(totalResult.count)
	let offset = 0
	let updated = 0

	while (true) {
		const recipients = await db
			.selectFrom('Recipient')
			.select([
				'id',
				'scheduleCron',
				'timeZone',
				'prevScheduledAt',
				'nextScheduledAt',
				'lastSentAt',
			])
			.orderBy('id')
			.offset(offset)
			.limit(options.batchSize)
			.execute()

		if (!recipients.length) break

		const updates = recipients.flatMap((recipient) => {
			const lastSentAt = lastSentMap.get(recipient.id) ?? null
			// Check if current value is the sentinel date
			const isSentinel =
				recipient.nextScheduledAt?.getTime() ===
				NEXT_SCHEDULE_SENTINEL_DATE.getTime()
			const shouldUpdateSchedule =
				!options.onlyMissing ||
				!recipient.prevScheduledAt ||
				!recipient.nextScheduledAt ||
				isSentinel
			const shouldUpdateLastSent = !options.onlyMissing || !recipient.lastSentAt

			const data: {
				prevScheduledAt?: Date
				nextScheduledAt?: Date
				lastSentAt?: Date | null
			} = {}

			if (shouldUpdateSchedule) {
				try {
					const scheduleWindow = getScheduleWindow(
						recipient.scheduleCron,
						recipient.timeZone,
						new Date(),
					)
					data.prevScheduledAt = scheduleWindow.prevScheduledAt
					data.nextScheduledAt = scheduleWindow.nextScheduledAt
				} catch {
					// Use sentinel dates when schedule can't be computed
					data.prevScheduledAt = PREV_SCHEDULE_SENTINEL_DATE
					data.nextScheduledAt = NEXT_SCHEDULE_SENTINEL_DATE
				}
			}

			if (shouldUpdateLastSent && lastSentAt !== recipient.lastSentAt) {
				data.lastSentAt = lastSentAt
			}

			if (!Object.keys(data).length) return []

			return db
				.updateTable('Recipient')
				.set({ ...data, updatedAt: new Date() })
				.where('id', '=', recipient.id)
		})

		if (updates.length) {
			await batch(updates, { atomic: false })
			updated += updates.length
		}

		offset += recipients.length
		const elapsed = Math.round(performance.now() - start)
		console.log(
			`Processed ${Math.min(offset, total)}/${total} recipients in ${elapsed}ms`,
		)
	}

	console.log(`Backfill complete. Updated ${updated} recipients.`)
}

await run()
	.catch((error) => {
		console.error('Backfill failed:', error)
		process.exitCode = 1
	})
	.finally(async () => {
		sqliteStorage.close()
	})
