declare module 'kody:runtime' {
	import type { SqlStorage } from '#app/utils/storage/types.ts'

	export function packageStorage(): SqlStorage & {
		get(key: string): Promise<string | null>
		set(key: string, value: string): Promise<void>
	}
	export const packageContext:
		| {
				cookiePrefix: string
		  }
		| undefined
	export function credential(
		key: 'twilio' | 'stripe',
	): Promise<{
		fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
		sign(input: {
			type: 'hmac'
			algorithm: 'hmac-sha1'
			encoding: 'base64'
			host: string
			payload: { type: 'url.form-sorted'; url: string; body: string }
		}): Promise<string>
	}>
	export const workflows: {
		create(input: {
			packageId?: string
			exportName: string
			idempotencyKey: string
			runAt: string | Date
			params: Record<string, unknown>
			safeToRepeat?: boolean
		}): Promise<unknown>
	}
	export const kody: {
		appRateLimit(input: {
			key: string
			limit: number
			windowSeconds: number
			edge?: boolean
		}): Promise<{ allowed: boolean; retryAfterSeconds: number }>
	}
}
