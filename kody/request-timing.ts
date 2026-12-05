import { AsyncLocalStorage } from 'node:async_hooks'

export type KodyRequestTiming = {
	configDuration?: number
	rateLimitDuration?: number
	requestDuration?: number
	sqlDuration: number
	sqlCount: number
}

const requestTimingStorage = new AsyncLocalStorage<KodyRequestTiming>()

export function createRequestTiming(): KodyRequestTiming {
	return { sqlDuration: 0, sqlCount: 0 }
}

export function withRequestTiming<T>(
	timing: KodyRequestTiming,
	callback: () => T,
) {
	return requestTimingStorage.run(timing, callback)
}

export async function recordSqlCall<T>(operation: () => Promise<T>) {
	const timing = requestTimingStorage.getStore()
	if (!timing) return operation()

	const startedAt = performance.now()
	timing.sqlCount++
	try {
		return await operation()
	} finally {
		timing.sqlDuration += performance.now() - startedAt
	}
}

export function appendRequestTiming(
	response: Response,
	timing: KodyRequestTiming,
) {
	const entries = [
		timing.configDuration === undefined
			? null
			: `gt_cfg;dur=${formatDuration(timing.configDuration)}`,
		timing.rateLimitDuration === undefined
			? null
			: `gt_rl;dur=${formatDuration(timing.rateLimitDuration)}`,
		timing.requestDuration === undefined
			? null
			: `gt_rr;dur=${formatDuration(timing.requestDuration)}`,
		`gt_sql;dur=${formatDuration(timing.sqlDuration)};desc="n=${timing.sqlCount}"`,
	].filter((entry): entry is string => entry !== null)
	const headers = new Headers(response.headers)
	headers.append('Server-Timing', entries.join(', '))
	return new Response(response.body, {
		headers,
		status: response.status,
		statusText: response.statusText,
	})
}

function formatDuration(duration: number) {
	return Math.max(0, duration).toFixed(1)
}
