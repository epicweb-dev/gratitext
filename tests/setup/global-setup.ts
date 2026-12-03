import path from 'node:path'
import { testWorkerId } from './test-worker-id.ts'
import fsExtra from 'fs-extra'
import 'dotenv/config'
import '#app/utils/env.server.ts'
import { migrateStorage } from '#app/utils/storage/migrate.server.ts'
import { SqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import { loadMigrations } from '#app/utils/storage/load-migrations.server.ts'

export const BASE_DATABASE_PATH = path.join(
	process.cwd(),
	`./tests/prisma/base.${testWorkerId}.db`,
)

export async function setup() {
	await fsExtra.remove(BASE_DATABASE_PATH)
	const storage = new SqliteStorage(BASE_DATABASE_PATH)
	await migrateStorage(storage, await loadMigrations())
	storage.close()
}
