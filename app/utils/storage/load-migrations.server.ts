import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Migration } from './migrate.server.ts'

export async function loadMigrations(
	migrationsPath = path.resolve(process.cwd(), 'prisma/migrations'),
) {
	const entries = await readdir(migrationsPath, { withFileTypes: true })
	const directories = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort()
	const migrations: Migration[] = []
	for (const name of directories) {
		const migrationPath = path.join(migrationsPath, name, 'migration.sql')
		migrations.push({
			name,
			sql: await readFile(migrationPath, 'utf8'),
		})
	}
	return migrations
}
