import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Database as BunDatabase } from 'bun:sqlite'
import type { DatabaseSync as NodeDatabase } from 'node:sqlite'
import { splitSqlStatements } from './migrate.server.ts'
import type {
	SqlBatchEntry,
	SqlParams,
	SqlResult,
	SqlStorage,
} from './types.ts'

type SqlBoundValue = string | number | null

type SqliteBackend =
	| { kind: 'bun'; database: BunDatabase }
	| { kind: 'node'; database: NodeDatabase }

type SqliteStatement = {
	columns: string[]
	all(params: SqlBoundValue[]): Record<string, unknown>[]
	run(params: SqlBoundValue[]): { changes: number | bigint }
}

const maxRows = 1000
const maxBatchEntries = 50
const maxBatchParams = 100
const maxBatchResultBytes = 1024 * 1024

export class SqliteStorage implements SqlStorage {
	private database: SqliteBackend | undefined
	private databasePromise: Promise<SqliteBackend> | undefined

	constructor(
		private readonly databasePath: string | (() => string) = () => {
			return process.env.DATABASE_PATH ?? './prisma/sqlite.db'
		},
	) {}

	async sql(query: string, params: SqlParams = []): Promise<SqlResult> {
		const statements = splitSqlStatements(query)
		if (!statements.length) return emptyResult()
		if (statements.length > 1 && params.length > 0) {
			throw new Error(
				'SqlStorage.sql only supports parameters for a single statement.',
			)
		}
		const database = await this.getDatabase()
		const results = statements.map((statement, index) =>
			this.executeStatement(
				database,
				statement,
				index === statements.length - 1 ? params.map(toSqlValue) : [],
			),
		)
		const lastResult = results.at(-1)!
		return {
			...lastResult,
			rowsRead: results.reduce((total, result) => total + result.rowsRead, 0),
			rowsWritten: results.reduce(
				(total, result) => total + result.rowsWritten,
				0,
			),
		}
	}

	async sqlBatch(entries: SqlBatchEntry[]): Promise<SqlResult[]> {
		if (
			!Array.isArray(entries) ||
			entries.length < 1 ||
			entries.length > maxBatchEntries
		) {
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
		const database = await this.getDatabase()
		const runBatch = () => {
			const transactionResults = preparedEntries.map(({ query, params }) =>
				this.executeStatement(database, query, params),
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
		}
		let results: SqlResult[]
		if (database.kind === 'bun') {
			results = database.database.transaction(runBatch)()
		} else {
			database.database.exec('BEGIN')
			try {
				results = runBatch()
				database.database.exec('COMMIT')
			} catch (error) {
				database.database.exec('ROLLBACK')
				throw error
			}
		}
		return results
	}

	close() {
		this.database?.database.close()
		this.database = undefined
		this.databasePromise = undefined
	}

	private async getDatabase() {
		if (this.database) return this.database
		if (this.databasePromise) return this.databasePromise
		this.databasePromise = this.openDatabase()
		return this.databasePromise
	}

	private async openDatabase() {
		const configuredPath =
			typeof this.databasePath === 'function'
				? this.databasePath()
				: this.databasePath
		let database: SqliteBackend['database']
		if (configuredPath !== ':memory:') {
			const resolvedPath = path.resolve(process.cwd(), configuredPath)
			mkdirSync(path.dirname(resolvedPath), { recursive: true })
			if (typeof Bun !== 'undefined') {
				const { Database } = await import('bun:sqlite')
				database = new Database(resolvedPath, { create: true })
			} else {
				const { DatabaseSync } = await import('node:sqlite')
				database = new DatabaseSync(resolvedPath)
			}
		} else {
			if (typeof Bun !== 'undefined') {
				const { Database } = await import('bun:sqlite')
				database = new Database(':memory:')
			} else {
				const { DatabaseSync } = await import('node:sqlite')
				database = new DatabaseSync(':memory:')
			}
		}
		const backend: SqliteBackend =
			typeof Bun !== 'undefined'
				? { kind: 'bun', database: database as BunDatabase }
				: { kind: 'node', database: database as NodeDatabase }
		backend.database.exec('PRAGMA foreign_keys = ON')
		this.database = backend
		this.databasePromise = undefined
		return this.database
	}

	private executeStatement(
		database: SqliteBackend,
		query: string,
		params: SqlBoundValue[],
	): SqlResult {
		const statement = this.prepareStatement(database, query)
		const columns = statement.columns
		if (columns.length) {
			const allRows = statement.all(params)
			const rows = allRows.slice(0, maxRows)
			const isMutation = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query)
			const changes = isMutation ? this.getChanges(database) : 0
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
		const result = statement.run(params)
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

	private prepareStatement(
		database: SqliteBackend,
		query: string,
	): SqliteStatement {
		if (database.kind === 'bun') {
			const statement = database.database.query(query)
			return {
				columns: [...statement.columnNames],
				all: (params) => statement.all(...params) as Record<string, unknown>[],
				run: (params) => statement.run(...params),
			}
		}
		const statement = database.database.prepare(query)
		return {
			columns: statement.columns().map(({ name }) => name),
			all: (params) => statement.all(...params) as Record<string, unknown>[],
			run: (params) => statement.run(...params),
		}
	}

	private getChanges(database: SqliteBackend) {
		const query = 'SELECT changes() AS rowCount'
		const row =
			database.kind === 'bun'
				? database.database.query<{ rowCount: number }, []>(query).get()
				: (database.database.prepare(query).get() as
						| { rowCount?: number | bigint }
						| undefined)
		return Number(row?.rowCount ?? 0)
	}
}

export const sqliteStorage = new SqliteStorage()
export const storage = sqliteStorage

function toSqlValue(value: unknown): SqlBoundValue {
	if (value instanceof Date) {
		throw new TypeError(
			'SqlStorage parameters must be primitive values, not Date.',
		)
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
