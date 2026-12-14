import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { TABLES } from '../kody/data-tables.ts'

const rowSchema = z.record(
	z.string(),
	z.union([z.string(), z.number(), z.null()]),
)
type Row = z.infer<typeof rowSchema>

function indexRows(rows: Row[], columns: readonly string[]) {
	const indexed = new Map<string, Row>()
	for (const row of rows) {
		const parts = columns.map((column) => row[column])
		if (parts.some((part) => typeof part !== 'string' || !part)) {
			throw new Error('Missing primary key in snapshot')
		}
		const key = JSON.stringify(parts)
		if (indexed.has(key)) throw new Error('Duplicate primary key in snapshot')
		indexed.set(key, row)
	}
	return indexed
}

function sameRow(a: Row, b: Row) {
	return (
		Object.keys(a).length === Object.keys(b).length &&
		Object.keys(a).every((column) => a[column] === b[column])
	)
}

export function rollbackDelta(baseline: unknown, current: unknown) {
	const snapshot = z.record(z.string(), z.array(rowSchema))
	const before = snapshot.parse(baseline)
	const after = snapshot.parse(current)
	return Object.fromEntries(
		TABLES.map(({ name: table, key: columns }) => {
			if (!before[table] || !after[table]) {
				throw new Error(`Missing table in snapshot: ${table}`)
			}
			const previous = indexRows(before[table], columns)
			const latest = indexRows(after[table], columns)
			const inserted: Row[] = []
			const updated: { before: Row; after: Row }[] = []
			const deleted: Row[] = []
			for (const [key, row] of latest) {
				const old = previous.get(key)
				if (!old) inserted.push(row)
				else if (!sameRow(old, row)) updated.push({ before: old, after: row })
			}
			for (const [key, row] of previous) {
				if (!latest.has(key)) deleted.push(row)
			}
			return [table, { inserted, updated, deleted }]
		}),
	)
}

export async function snapshotRows(
	readPage: (query: string) => Promise<Row[]>,
) {
	const snapshot: Record<string, Row[]> = {}
	const pageSize = 200
	for (const { name, key } of TABLES) {
		const order = key.map((column) => `"${column}"`).join(', ')
		const rows: Row[] = []
		for (let offset = 0; ; offset += pageSize) {
			const page = await readPage(
				`SELECT * FROM "${name}" ORDER BY ${order} LIMIT ${pageSize} OFFSET ${offset}`,
			)
			rows.push(...page)
			if (page.length < pageSize) break
		}
		indexRows(rows, key)
		snapshot[name] = rows
	}
	return snapshot
}

async function readKodySnapshot(org: string, packageId: string) {
	return snapshotRows(async (query) => {
		const child = Bun.spawn(
			[
				'npx',
				'-y',
				'@kodycodes/cli',
				'api',
				'storageQuery',
				'--org',
				org,
				'--json',
				'--params',
				JSON.stringify({
					storage_id: `package:${encodeURIComponent(packageId)}`,
					query,
					writable: false,
				}),
			],
			{ stdout: 'pipe', stderr: 'ignore' },
		)
		const result = await new Response(child.stdout).text()
		if ((await child.exited) !== 0) throw new Error('Kody storage query failed')
		const page = z
			.object({
				rows: z.array(rowSchema),
				truncated: z.literal(false),
				rows_written: z.literal(0),
			})
			.safeParse(JSON.parse(result))
		if (!page.success)
			throw new Error('Kody did not return a complete read-only page')
		return page.data.rows
	})
}

if (import.meta.main) {
	const [action, first, second, output] = Bun.argv.slice(2)
	if (
		!first ||
		!second ||
		!output ||
		(action !== 'snapshot' && action !== 'delta')
	) {
		throw new Error(
			'Usage: gratitext-rollback.ts snapshot ORG PACKAGE_ID OUTPUT or delta BASELINE CURRENT OUTPUT',
		)
	}
	const result =
		action === 'snapshot'
			? await readKodySnapshot(first, second)
			: rollbackDelta(
					await Bun.file(first).json(),
					await Bun.file(second).json(),
				)
	await writeFile(output, JSON.stringify(result) + '\n', {
		mode: 0o600,
		flag: 'wx',
	})
}
