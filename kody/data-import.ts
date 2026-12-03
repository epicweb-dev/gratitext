// Lead-authored. GratiText production data import/verify for Kody package storage.
// Wire verbatim as package export `./data-import` (entry bundled like migrate.js).
// Sessions are intentionally NOT imported (users sign in again after cutover).
import { packageStorage } from 'kody:runtime'

type Row = Record<string, unknown>
const clearConfirmation = 'clear-all-gratitext-data'
const insertConfirmation = 'import-gratitext-data'
const maxRowsPerInsert = 2000

export const TABLES: ReadonlyArray<{ name: string; key: readonly string[] }> = [
	{ name: 'Role', key: ['id'] },
	{ name: 'Permission', key: ['id'] },
	{ name: 'User', key: ['id'] },
	{ name: 'Password', key: ['userId'] },
	{ name: '_RoleToUser', key: ['A', 'B'] },
	{ name: '_PermissionToRole', key: ['A', 'B'] },
	{ name: 'Verification', key: ['id'] },
	{ name: 'Recipient', key: ['id'] },
	{ name: 'Message', key: ['id'] },
	{ name: 'SendClaim', key: ['key'] },
	{ name: 'SourceNumber', key: ['id'] },
	{ name: 'OptOut', key: ['id'] },
]

const DATE_COLUMNS = new Set([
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

export function normalizeValue(column: string, value: unknown) {
	if (value === null || value === undefined) return null
	if (DATE_COLUMNS.has(column)) {
		const date =
			typeof value === 'number' || /^-?\d+$/.test(String(value))
				? new Date(Number(value))
				: new Date(String(value))
		if (Number.isNaN(date.getTime())) {
			throw new Error(`Bad date in ${column}: ${String(value).slice(0, 40)}`)
		}
		return date.toISOString()
	}
	if (typeof value === 'boolean') return value ? 1 : 0
	if (typeof value === 'number' || typeof value === 'string') return value
	throw new Error(`Unsupported value type in ${column}: ${typeof value}`)
}

export function normalizeRow(row: Row) {
	const out: Record<string, string | number | null> = {}
	for (const column of Object.keys(row).sort()) {
		out[column] = normalizeValue(column, row[column])
	}
	return out
}

export async function tableDigest(name: string, rows: Row[]) {
	const table = TABLES.find((t) => t.name === name)
	if (!table) throw new Error(`Unknown table ${name}`)
	const normalized = rows.map(normalizeRow)
	const sortKey = (r: Record<string, unknown>) =>
		table.key.map((k) => String(r[k])).join('\u0000')
	normalized.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0))
	const text = normalized.map((r) => JSON.stringify(r)).join('\n')
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
	return {
		count: normalized.length,
		sha256: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''),
	}
}

function quote(identifier: string) {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) throw new Error(`Bad identifier ${identifier}`)
	return `"${identifier}"`
}

/** Deletes all app rows (sessions included) in FK-safe order. Leaves _kody_migrations. */
export async function clearAll(confirm: string) {
	if (confirm !== clearConfirmation) {
		throw new Error('Clear requires explicit confirmation.')
	}
	const storage = packageStorage()
	const names = ['Session', ...TABLES.map((t) => t.name)].reverse()
	await storage.sqlBatch(names.map((name) => ({ query: `DELETE FROM ${quote(name)}` })))
	return { cleared: names }
}

/** Inserts up to 2,000 rows for one table with 50 statements per atomic batch. */
export async function insertRows({
	table,
	rows,
	confirm,
}: {
	table: string
	rows: Row[]
	confirm: string
}) {
	if (confirm !== insertConfirmation) {
		throw new Error('Insert requires explicit confirmation.')
	}
	if (!TABLES.some((t) => t.name === table)) throw new Error(`Unknown table ${table}`)
	if (rows.length > maxRowsPerInsert) {
		throw new Error(`Insert is limited to ${maxRowsPerInsert} rows per call.`)
	}
	if (rows.length === 0) return { table, inserted: 0 }
	const storage = packageStorage()
	const normalized = rows.map(normalizeRow)
	const columns = Object.keys(normalized[0]!)
	for (const row of normalized) {
		if (Object.keys(row).join(',') !== columns.join(',')) {
			throw new Error(`Inconsistent columns in ${table}`)
		}
	}
	if (columns.length > 100) throw new Error(`Too many columns in ${table}`)
	// Multi-row INSERTs: at most 100 params per statement, 50 statements per atomic batch.
	const rowsPerStatement = Math.floor(100 / columns.length)
	const columnList = columns.map(quote).join(', ')
	const placeholders = `(${columns.map(() => '?').join(', ')})`
	const entries: { query: string; params: Array<string | number | null> }[] = []
	for (let i = 0; i < normalized.length; i += rowsPerStatement) {
		const chunk = normalized.slice(i, i + rowsPerStatement)
		entries.push({
			query: `INSERT INTO ${quote(table)} (${columnList}) VALUES ${chunk.map(() => placeholders).join(', ')}`,
			params: chunk.flatMap((row) => columns.map((c) => row[c]!)),
		})
	}
	for (let i = 0; i < entries.length; i += 50) {
		await storage.sqlBatch(entries.slice(i, i + 50))
	}
	return { table, inserted: normalized.length }
}

/** Reads every imported table back from Kody storage and digests it. */
export async function verifyAll() {
	const storage = packageStorage()
	const result: Record<string, { count: number; sha256: string }> = {}
	for (const table of TABLES) {
		const rows: Row[] = []
		const order = table.key.map(quote).join(', ')
		for (let offset = 0; ; offset += 500) {
			const page = await storage.sql(
				`SELECT * FROM ${quote(table.name)} ORDER BY ${order} LIMIT 500 OFFSET ${offset}`,
			)
			rows.push(...(page.rows as Row[]))
			if (page.rows.length < 500) break
		}
		result[table.name] = await tableDigest(table.name, rows)
	}
	const sessions = await storage.sql('SELECT COUNT(*) AS n FROM "Session"')
	return { tables: result, sessionCount: Number((sessions.rows[0] as Row).n) }
}

export default async function dataImport(
	params:
		| { action: 'clear'; confirm: string }
		| { action: 'insert'; table: string; rows: Row[]; confirm: string }
		| { action: 'verify' },
) {
	if (params.action === 'clear') return clearAll(params.confirm)
	if (params.action === 'insert') return insertRows(params)
	if (params.action === 'verify') return verifyAll()
	throw new Error('Unknown action')
}
