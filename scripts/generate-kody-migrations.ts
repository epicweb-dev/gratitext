import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const migrationsPath = path.resolve(process.cwd(), 'prisma/migrations')
const outputPath = path.resolve(process.cwd(), 'kody/migrations.ts')
const directories = (await readdir(migrationsPath, { withFileTypes: true }))
	.filter((entry) => entry.isDirectory())
	.map((entry) => entry.name)
	.sort()
const migrations = []
for (const name of directories) {
	migrations.push({
		name,
		sql: await readFile(path.join(migrationsPath, name, 'migration.sql'), 'utf8'),
	})
}

await writeFile(
	outputPath,
	`import type { Migration } from '../app/utils/storage/migrate.server.ts'\n\nexport const kodyMigrations = ${JSON.stringify(migrations)} satisfies readonly Migration[]\n`,
)
