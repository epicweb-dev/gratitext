export type SqlValue = string | number | boolean | null

export type SqlParams = readonly SqlValue[]

export type SqlBatchEntry = {
	query: string
	params?: SqlParams
}

export type SqlResult = {
	columns: string[]
	rows: Record<string, unknown>[]
	rowCount: number
	rowsRead: number
	rowsWritten: number
	truncated: boolean
	warning: string | null
}

export interface SqlStorage {
	sql(query: string, params?: SqlParams): Promise<SqlResult>
	sqlBatch(entries: SqlBatchEntry[]): Promise<SqlResult[]>
}

declare module 'kody:runtime' {
	export function packageStorage(): SqlStorage
}
