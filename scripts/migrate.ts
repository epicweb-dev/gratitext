import { migrateStorage } from '#app/utils/storage/migrate.server.ts'
import { loadMigrations } from '#app/utils/storage/load-migrations.server.ts'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'

try {
	const applied = await migrateStorage(sqliteStorage, await loadMigrations())
	for (const migration of applied) console.log(`Applied migration ${migration}`)
} finally {
	sqliteStorage.close()
}
