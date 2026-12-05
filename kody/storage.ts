import { packageStorage } from 'kody:runtime'
import { type SqlStorage } from '../app/utils/storage/types.ts'
import { recordSqlCall } from './request-timing.ts'

let resolvedStorage: SqlStorage | undefined

function getStorage() {
	return (resolvedStorage ??= packageStorage())
}

export const storage: SqlStorage = {
	sql(query, params) {
		return recordSqlCall(() => getStorage().sql(query, params))
	},
	sqlBatch(entries) {
		return recordSqlCall(() => getStorage().sqlBatch(entries))
	},
}
