import type { SqlBatchEntry, SqlStorage } from './types.ts'

export type Migration = {
	name: string
	sql: string
}

type MigrateStorageOptions = {
	omitPragmaStatements?: boolean
}

const maxBatchEntries = 50
const checkpointEntries = 1
const migrationBatchSize = maxBatchEntries - checkpointEntries

export async function migrateStorage(
	storage: SqlStorage,
	migrations: readonly Migration[],
	options: MigrateStorageOptions = {},
) {
	await storage.sql(`
		CREATE TABLE IF NOT EXISTS "_kody_migrations" (
			"migration_name" TEXT NOT NULL PRIMARY KEY,
			"checksum" TEXT NOT NULL,
			"statement_count" INTEGER NOT NULL,
			"completed_statements" INTEGER NOT NULL
		)
	`)

	const availableMigrations = [...migrations].sort((a, b) =>
		a.name.localeCompare(b.name),
	)
	const legacyApplied = await getLegacyAppliedMigrations(storage)
	const tracked = await storage.sql(
		'SELECT migration_name, checksum, statement_count, completed_statements FROM "_kody_migrations"',
	)
	const migrationState = new Map(
		tracked.rows.map((row) => [
			String(row.migration_name),
			{
				checksum: String(row.checksum),
				statementCount: Number(row.statement_count),
				completedStatements: Number(row.completed_statements),
			},
		]),
	)
	const applied: string[] = []

	for (const migration of availableMigrations) {
		const statements = splitSqlStatements(migration.sql).filter(
			(statement) =>
				!options.omitPragmaStatements || !isPragmaStatement(statement),
		)
		const checksum = checksumSql(migration.sql)
		const state = migrationState.get(migration.name)
		if (state && state.checksum !== checksum) {
			throw new Error(
				`Migration ${migration.name} changed after it started applying.`,
			)
		}
		if (state && state.statementCount !== statements.length) {
			throw new Error(
				`Migration ${migration.name} has a different statement count than its recorded state.`,
			)
		}
		if (state?.completedStatements === statements.length) continue

		if (legacyApplied.has(migration.name) && !state) {
			await checkpointMigration(storage, migration.name, checksum, statements.length, statements.length)
			applied.push(migration.name)
			continue
		}

		let completed = state?.completedStatements ?? 0
		if (completed > statements.length) {
			throw new Error(
				`Migration ${migration.name} has an invalid completed statement count.`,
			)
		}
		while (completed < statements.length) {
			const end = Math.min(completed + migrationBatchSize, statements.length)
			const entries: SqlBatchEntry[] = statements
				.slice(completed, end)
				.map((query) => ({ query }))
			entries.push({
				query: `
					INSERT INTO "_kody_migrations"
						("migration_name", "checksum", "statement_count", "completed_statements")
					VALUES (?, ?, ?, ?)
					ON CONFLICT("migration_name") DO UPDATE SET
						"checksum" = excluded."checksum",
						"statement_count" = excluded."statement_count",
						"completed_statements" = excluded."completed_statements"
				`,
				params: [migration.name, checksum, statements.length, end],
			})
			await storage.sqlBatch(entries)
			completed = end
		}
		applied.push(migration.name)
	}

	return applied
}

export function splitSqlStatements(sql: string) {
	const statements: string[] = []
	let start = 0
	let index = 0
	let quote: "'" | '"' | '`' | ']' | null = null
	let lineComment = false
	let blockComment = false

	while (index < sql.length) {
		const current = sql[index]!
		const next = sql[index + 1]

		if (lineComment) {
			if (current === '\n') lineComment = false
			index++
			continue
		}
		if (blockComment) {
			if (current === '*' && next === '/') {
				blockComment = false
				index += 2
			} else {
				index++
			}
			continue
		}
		if (quote) {
			if (current === quote) {
				if (quote !== ']' && next === quote) {
					index += 2
					continue
				}
				quote = null
			}
			index++
			continue
		}
		if (current === '-' && next === '-') {
			lineComment = true
			index += 2
			continue
		}
		if (current === '/' && next === '*') {
			blockComment = true
			index += 2
			continue
		}
		if (current === "'" || current === '"' || current === '`') {
			quote = current
			index++
			continue
		}
		if (current === '[') {
			quote = ']'
			index++
			continue
		}
		if (current === ';') {
			pushStatement(sql.slice(start, index), statements)
			start = index + 1
		}
		index++
	}

	if (quote || blockComment) {
		throw new Error('Cannot split SQL with an unterminated quote or comment.')
	}
	pushStatement(sql.slice(start), statements)
	for (const statement of statements) {
		if (/^\s*(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(statement)) {
			throw new Error(
				'SQL migrations must not contain transaction control statements; sqlBatch provides atomic batches.',
			)
		}
	}
	return statements
}

function isPragmaStatement(statement: string) {
	let content = statement.trimStart()
	while (content.startsWith('--') || content.startsWith('/*')) {
		if (content.startsWith('--')) {
			const lineEnd = content.search(/[\r\n]/)
			if (lineEnd === -1) return false
			content = content.slice(lineEnd).replace(/^(?:\r\n|\r|\n)/, '').trimStart()
		} else {
			const commentEnd = content.indexOf('*/', 2)
			if (commentEnd === -1) return false
			content = content.slice(commentEnd + 2).trimStart()
		}
	}
	return /^PRAGMA\b/i.test(content)
}

async function getLegacyAppliedMigrations(storage: SqlStorage) {
	const table = await storage.sql(
		`SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'`,
	)
	if (!table.rows.length) return new Set<string>()
	const migrations = await storage.sql(
		'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL',
	)
	return new Set(migrations.rows.map((row) => String(row.migration_name)))
}

async function checkpointMigration(
	storage: SqlStorage,
	name: string,
	checksum: string,
	statementCount: number,
	completedStatements: number,
) {
	await storage.sqlBatch([
		{
			query: `
				INSERT INTO "_kody_migrations"
					("migration_name", "checksum", "statement_count", "completed_statements")
				VALUES (?, ?, ?, ?)
				ON CONFLICT("migration_name") DO UPDATE SET
					"checksum" = excluded."checksum",
					"statement_count" = excluded."statement_count",
					"completed_statements" = excluded."completed_statements"
			`,
			params: [name, checksum, statementCount, completedStatements],
		},
	])
}

function pushStatement(fragment: string, statements: string[]) {
	const statement = fragment.trim()
	if (statement && !/^(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/\s*)*$/.test(statement)) {
		statements.push(statement)
	}
}

function checksumSql(sql: string) {
	let hash = 2166136261
	for (let index = 0; index < sql.length; index++) {
		hash ^= sql.charCodeAt(index)
		hash = Math.imul(hash, 16777619)
	}
	return (hash >>> 0).toString(16).padStart(8, '0')
}
