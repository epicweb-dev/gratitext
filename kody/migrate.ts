import { packageStorage } from 'kody:runtime'
import { migrateStorage } from '../app/utils/storage/migrate.server.ts'
import { kodyMigrations } from './migrations.ts'

export default function migrate() {
	return migrateStorage(packageStorage(), kodyMigrations, {
		omitPragmaStatements: true,
	})
}
