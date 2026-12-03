import { expect, test } from 'bun:test'
import { kodyMigrations } from '../../../kody/migrations.ts'
import { migrateStorage } from './migrate.server.ts'
import { SqliteStorage } from './sqlite.server.ts'
import { type SqlStorage } from './types.ts'

test('Kody migrations omit SQLite PRAGMAs rejected by atomic SQL batches', async () => {
	const sqlite = new SqliteStorage(':memory:')
	const storage: SqlStorage = {
		sql: (query, params) => sqlite.sql(query, params),
		sqlBatch: (entries) => {
			if (entries.some(({ query }) => /\bPRAGMA\b/i.test(query))) {
				throw new Error('Non-transactional PRAGMA rejected by sqlBatch.')
			}
			return sqlite.sqlBatch(entries)
		},
	}

	try {
		const applied = await migrateStorage(storage, kodyMigrations, {
			omitPragmaStatements: true,
		})
		const tableResult = await sqlite.sql(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
				'User', 'Password', 'Session', 'Permission', 'Role', 'Verification',
				'Recipient', 'Message', 'SendClaim', 'SourceNumber', 'OptOut',
				'_PermissionToRole', '_RoleToUser', '_kody_migrations'
			)`,
		)
		const migrationResult = await sqlite.sql(
			'SELECT COUNT(*) AS count FROM "_kody_migrations"',
		)

		expect(applied).toHaveLength(kodyMigrations.length)
		expect(tableResult.rows).toHaveLength(14)
		expect(Number(migrationResult.rows[0]?.count)).toBe(kodyMigrations.length)
	} finally {
		sqlite.close()
	}
})
