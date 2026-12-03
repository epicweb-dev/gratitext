import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fsExtra from 'fs-extra'
import { createId } from '@paralleldrive/cuid2'
import { db } from '#app/utils/db.server.ts'
import { loadMigrations } from '#app/utils/storage/load-migrations.server.ts'
import { migrateStorage } from '#app/utils/storage/migrate.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import { cleanupDb, seedAccessControl } from '#tests/db-utils.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const fixturesDirPath = path.join(__dirname, '..', 'fixtures')
const defaultSourceNumber = '555-555-5555'

async function ensureSourceNumber() {
	const existingSourceNumber = await db
		.selectFrom('SourceNumber')
		.select('id')
		.executeTakeFirst()
	if (existingSourceNumber) return

	const now = new Date()
	await db
		.insertInto('SourceNumber')
		.values({
			id: createId(),
			phoneNumber: defaultSourceNumber,
			createdAt: now,
			updatedAt: now,
		})
		.execute()
}

/**
 * Playwright global setup - runs once before all tests
 * Cleans up fixtures directory to prevent stale data from previous runs
 */
export default async function globalSetup() {
	// Clean up fixtures directory to prevent stale mock data
	await fsExtra.emptyDir(fixturesDirPath)

	// Run database setup
	await migrateStorage(sqliteStorage, await loadMigrations())
	await cleanupDb()
	await seedAccessControl()
	await ensureSourceNumber()

	console.log('✓ Playwright global setup complete')
}
