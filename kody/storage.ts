import { packageStorage } from 'kody:runtime'
import type { SqlStorage } from '../app/utils/storage/types.ts'

let resolvedStorage: SqlStorage | undefined

function getStorage() {
	return (resolvedStorage ??= packageStorage())
}

export const storage: SqlStorage = {
	sql(query, params) {
		return getStorage().sql(query, params)
	},
	sqlBatch(entries) {
		return getStorage().sqlBatch(entries)
	},
}
