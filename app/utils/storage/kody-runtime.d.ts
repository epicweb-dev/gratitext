declare module 'kody:runtime' {
	import type { SqlStorage } from '#app/utils/storage/types.ts'

	export function packageStorage(): SqlStorage
}
