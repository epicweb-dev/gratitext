import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { splitSqlStatements } from './migrate.server.ts'
import type { SqlBatchEntry, SqlParams, SqlResult, SqlStorage } from './types.ts'

const maxRows = 1000
const maxBatchEntries = 50
const maxBatchParams = 100
const maxBatchResultBytes = 1024 * 1024

export class SqliteStorage implements SqlStorage {
	private database: Database | undefined

	constructor(private readonly databasePath: string | (() => string) = () => {
		return process.env.DATABASE_PATH ?? './prisma/sqlite.db'
	}) {}

	async sql(query: string, params: SqlParams = []): Promise<SqlResult> {
		const statements = splitSqlStatements(query)
		if (!statements.length) return emptyResult()
		if (statements.length > 1 && params.length > 0) {
			throw new Error(
				'SqlStorage.sql only supports parameters for a single statement.',
			)
		}
		const results = statements.map((statement, index) =>
			this.executeStatement(
				statement,
				index === statements.length - 1 ? params.map(toSqlValue) : [],
			),
		)
		const lastResult = results.at(-1)!
		return {
			...lastResult,
			rowsRead: results.reduce((total, result) => total + result.rowsRead, 0),
			rowsWritten: results.reduce((total, result) => total + result.rowsWritten, 0),
		}
	}

	async sqlBatch(entries: SqlBatchEntry[]): Promise<SqlResult[]> {
		if (!Array.isArray(entries) || entries.length < 1 || entries.length > maxBatchEntries) {
			throw new RangeError(
				`SqlStorage.sqlBatch requires between 1 and ${maxBatchEntries} entries.`,
			)
		}
		const preparedEntries = entries.map((entry, index) => {
			if (!entry || typeof entry.query !== 'string') {
				throw new TypeError(`SqlStorage.sqlBatch entry ${index} is invalid.`)
			}
			const statements = splitSqlStatements(entry.query)
			if (statements.length !== 1) {
				throw new Error(
					`SqlStorage.sqlBatch entry ${index} must contain exactly one statement.`,
				)
			}
			const params = entry.params ?? []
			if (params.length > maxBatchParams) {
				throw new RangeError(
					`SqlStorage.sqlBatch entry ${index} exceeds the ${maxBatchParams}-parameter limit.`,
				)
			}
			return {
				query: statements[0]!,
				params: params.map(toSqlValue),
			}
		})
		const database = this.getDatabase()
		const results = database.transaction(() => {
			const transactionResults = preparedEntries.map(({ query, params }) =>
				this.executeStatement(query, params),
			)
			const resultBytes = new TextEncoder().encode(
				JSON.stringify(transactionResults),
			).length
			if (resultBytes > maxBatchResultBytes) {
				throw new RangeError(
					'SqlStorage.sqlBatch results exceed the 1 MiB combined response limit.',
				)
			}
			return transactionResults
		})()
		return results
	}

	close() {
		this.database?.close()
		this.database = undefined
	}

	private getDatabase() {
		if (this.database) return this.database
		const configuredPath =
			typeof this.databasePath === 'function'
				? this.databasePath()
				: this.databasePath
		if (configuredPath !== ':memory:') {
			const resolvedPath = path.resolve(process.cwd(), configuredPath)
			mkdirSync(path.dirname(resolvedPath), { recursive: true })
			this.database = new Database(resolvedPath, { create: true })
		} else {
			this.database = new Database(':memory:')
		}
		this.database.exec('PRAGMA foreign_keys = ON')
		return this.database
	}

	private executeStatement(query: string, params: SqlParams): SqlResult {
		const database = this.getDatabase()
		const statement = database.query(query)
		const columns = [...statement.columnNames]
		if (columns.length) {
			const allRows = statement.all(...params) as Record<string, unknown>[]
			const rows = allRows.slice(0, maxRows)
			const isMutation = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query)
			const changes = isMutation
				? Number(
						database.query<{ rowCount: number }, []>('SELECT changes() AS rowCount').get()
							?.rowCount ?? 0,
					)
				: 0
			return {
				columns,
				rows,
				rowCount: isMutation ? changes : allRows.length,
				rowsRead: allRows.length,
				rowsWritten: changes,
				truncated: allRows.length > maxRows,
				warning: null,
			}
		}
		const result = statement.run(...params)
		const changes = Number(result.changes)
		return {
			columns: [],
			rows: [],
			rowCount: changes,
			rowsRead: 0,
			rowsWritten: changes,
			truncated: false,
			warning: null,
		}
	}
}

export const sqliteStorage = new SqliteStorage()

function toSqlValue(value: unknown): SqlParams[number] {
	if (value instanceof Date) {
		throw new TypeError('SqlStorage parameters must be primitive values, not Date.')
	}
	if (typeof value === 'boolean') return value ? 1 : 0
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number'
	) {
		return value
	}
	throw new TypeError(
		`SqlStorage parameters must be primitive values; received ${Object.prototype.toString.call(value)}.`,
	)
}

function emptyResult(): SqlResult {
	return {
		columns: [],
		rows: [],
		rowCount: 0,
		rowsRead: 0,
		rowsWritten: 0,
		truncated: false,
		warning: null,
	}
}
