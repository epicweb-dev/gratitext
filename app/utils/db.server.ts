import { Kysely, type Compilable } from 'kysely'
import { parseRow, toSqlValue, SqlStorageDialect } from './storage/kysely-dialect.ts'
import type { DB } from './storage/schema.ts'
import { sqliteStorage } from './storage/sqlite.server.ts'
import type { SqlBatchEntry, SqlResult, SqlStorage } from './storage/types.ts'

const maxBatchEntries = 50

export const storage: SqlStorage = sqliteStorage

export async function batch(
	queries: readonly Compilable<unknown>[],
	options: { atomic?: boolean } = {},
): Promise<SqlResult[]> {
	if (!queries.length) return []
	if (queries.length > maxBatchEntries && options.atomic !== false) {
		throw new RangeError(
			`Atomic db.batch() supports at most ${maxBatchEntries} queries.`,
		)
	}

	const entries = queries.map((query) => {
		const compiled = query.compile()
		return {
			query: compiled.sql,
			params: compiled.parameters.map(toSqlValue),
		} satisfies SqlBatchEntry
	})
	const chunks =
		entries.length <= maxBatchEntries
			? [entries]
			: Array.from(
					{ length: Math.ceil(entries.length / maxBatchEntries) },
					(_, index) =>
						entries.slice(index * maxBatchEntries, (index + 1) * maxBatchEntries),
				)
	const results: SqlResult[] = []
	for (const chunk of chunks) {
		results.push(...(await storage.sqlBatch(chunk)))
	}
	return results.map((result) => ({
		...result,
		rows: result.rows.map(parseRow),
	}))
}

const kysely = new Kysely<DB>({
	dialect: new SqlStorageDialect(storage),
})

export const db = Object.assign(kysely, { batch })
