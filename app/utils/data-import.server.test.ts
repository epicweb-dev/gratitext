import { expect, mock, test } from 'bun:test'
import { kodyMigrations } from '../../kody/migrations.ts'
import { migrateStorage } from './storage/migrate.server.ts'
import { SqliteStorage } from './storage/sqlite.server.ts'

function dateValue(milliseconds: number, variant: number) {
	switch (variant % 3) {
		case 0:
			return milliseconds
		case 1:
			return String(milliseconds)
		default:
			return new Date(milliseconds).toISOString()
	}
}

test('imports and verifies 1,234 rows using migrated SQLite storage', async () => {
	const storage = new SqliteStorage(':memory:')
	await mock.module('kody:runtime', () => ({
		packageStorage: () => storage,
	}))

	try {
		await migrateStorage(storage, kodyMigrations, {
			omitPragmaStatements: true,
		})

		const { insertRows, tableDigest, verifyAll } =
			await import('../../kody/data-import.ts')
		const firstTimestamp = Date.UTC(2025, 0, 1)
		const userId = 'data-import-test-user'
		const recipientId = 'data-import-test-recipient'

		await insertRows({
			table: 'User',
			rows: [
				{
					id: userId,
					phoneNumber: '+15555550001',
					username: 'data-import-test',
					name: 'Data Import Test',
					stripeId: null,
					createdAt: dateValue(firstTimestamp, 0),
					updatedAt: dateValue(firstTimestamp + 1000, 1),
				},
			],
		})
		await insertRows({
			table: 'Recipient',
			rows: [
				{
					id: recipientId,
					name: 'Data Import Recipient',
					phoneNumber: '+15555550002',
					verified: true,
					scheduleCron: '0 9 * * *',
					timeZone: 'UTC',
					prevScheduledAt: null,
					nextScheduledAt: null,
					lastRemindedAt: null,
					lastSentAt: null,
					disabled: false,
					createdAt: dateValue(firstTimestamp, 1),
					updatedAt: dateValue(firstTimestamp + 1000, 2),
					userId,
				},
			],
		})

		const sourceRows = Array.from({ length: 1234 }, (_, index) => {
			const createdAt = firstTimestamp + index * 1000
			return {
				id: `data-import-message-${String(index).padStart(4, '0')}`,
				content: `Synthetic message ${index}`,
				sentAt:
					index % 4 === 0
						? null
						: dateValue(createdAt + 500, index + 2),
				order: index,
				twilioId: null,
				createdAt: dateValue(createdAt, index),
				updatedAt: dateValue(createdAt + 750, index + 1),
				recipientId,
			}
		})

		await insertRows({ table: 'Message', rows: sourceRows })
		const emptyInsert = await insertRows({ table: 'SendClaim', rows: [] })
		const verified = await verifyAll()
		const expected = await tableDigest('Message', sourceRows)

		expect(emptyInsert).toEqual({ table: 'SendClaim', inserted: 0 })
		expect(verified.tables.Message).toEqual(expected)
		expect(verified.tables.Message?.count).toBe(1234)
	} finally {
		storage.close()
		mock.restore()
	}
})
