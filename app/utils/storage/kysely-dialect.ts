import {
	SqliteAdapter,
	SqliteIntrospector,
	SqliteQueryCompiler,
	type CompiledQuery,
	type DatabaseConnection,
	type Dialect,
	type Driver,
	type Kysely,
	type QueryResult,
} from 'kysely'
import type { SqlParams, SqlStorage } from './types.ts'

const dateColumns = new Set([
	'createdAt',
	'updatedAt',
	'expirationDate',
	'expiresAt',
	'sentAt',
	'scheduledAt',
	'claimedAt',
	'prevScheduledAt',
	'nextScheduledAt',
	'lastRemindedAt',
	'lastSentAt',
])

const booleanColumns = new Set(['verified', 'disabled'])

export class SqlStorageDialect implements Dialect {
	constructor(private readonly storage: SqlStorage) {}

	createAdapter() {
		return new SqliteAdapter()
	}

	createDriver() {
		return new SqlStorageDriver(this.storage)
	}

	createIntrospector(db: Kysely<any>) {
		return new SqliteIntrospector(db)
	}

	createQueryCompiler() {
		return new SqliteQueryCompiler()
	}
}

class SqlStorageDriver implements Driver {
	constructor(private readonly storage: SqlStorage) {}

	async init() {}

	async acquireConnection() {
		return new SqlStorageConnection(this.storage)
	}

	async beginTransaction() {
		throw new Error(
			'Interactive transactions are not supported by SqlStorage; use db.batch() for atomic writes.',
		)
	}

	async commitTransaction() {
		throw new Error(
			'Interactive transactions are not supported by SqlStorage; use db.batch() for atomic writes.',
		)
	}

	async rollbackTransaction() {
		throw new Error(
			'Interactive transactions are not supported by SqlStorage; use db.batch() for atomic writes.',
		)
	}

	async releaseConnection() {}

	async destroy() {}
}

class SqlStorageConnection implements DatabaseConnection {
	constructor(private readonly storage: SqlStorage) {}

	async executeQuery<O>(compiledQuery: CompiledQuery): Promise<QueryResult<O>> {
		const result = await this.storage.sql(
			compiledQuery.sql,
			compiledQuery.parameters.map(toSqlValue),
		)
		if (result.truncated) {
			throw new Error(
				'SqlStorage capped this query at 1000 rows; paginate the query before executing it.',
			)
		}

		const rows = result.rows.map((row) => parseRow(row)) as O[]
		if (/^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(compiledQuery.sql)) {
			return { rows, numAffectedRows: BigInt(result.rowCount) }
		}
		return { rows }
	}

	async *streamQuery<O>(
		compiledQuery: CompiledQuery,
		chunkSize: number,
	): AsyncIterableIterator<QueryResult<O>> {
		const result = await this.executeQuery<O>(compiledQuery)
		for (let index = 0; index < result.rows.length; index += chunkSize) {
			yield { rows: result.rows.slice(index, index + chunkSize) }
		}
	}
}

export function toSqlValue(value: unknown): SqlParams[number] {
	if (value instanceof Date) return value.toISOString()
	if (typeof value === 'boolean') return value ? 1 : 0
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number'
	) {
		return value
	}
	throw new TypeError(
		`Unsupported SqlStorage parameter: ${Object.prototype.toString.call(value)}`,
	)
}

export function parseRow(row: Record<string, unknown>) {
	return Object.fromEntries(
		Object.entries(row).map(([column, value]) => {
			if (value == null) return [column, value]
			if (dateColumns.has(column)) return [column, parseDate(value)]
			if (booleanColumns.has(column)) {
				return [column, value === true || value === 1 || value === '1']
			}
			return [column, value]
		}),
	)
}

function parseDate(value: unknown): Date | unknown {
	if (value instanceof Date) return value
	if (typeof value === 'number') return new Date(value)
	if (typeof value === 'string') {
		if (/^-?\d+$/.test(value)) return new Date(Number(value))
		const parsed = new Date(value)
		if (!Number.isNaN(parsed.getTime())) return parsed
	}
	return value
}
