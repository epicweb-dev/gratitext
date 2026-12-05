import { expect, test } from 'bun:test'
import {
	appendRequestTiming,
	createRequestTiming,
	recordSqlCall,
	withRequestTiming,
} from '../../kody/request-timing.ts'

test('records SQL timing per request and appends sanitized Server-Timing entries', async () => {
	const firstRequest = createRequestTiming()
	const secondRequest = createRequestTiming()
	firstRequest.configDuration = 2.4
	firstRequest.rateLimitDuration = 1.2
	firstRequest.requestDuration = 8.1

	await Promise.all([
		withRequestTiming(firstRequest, async () => {
			await recordSqlCall(async () => {})
		}),
		withRequestTiming(secondRequest, async () => {
			await Promise.all([
				recordSqlCall(async () => {}),
				recordSqlCall(async () => {}),
			])
		}),
	])

	expect(firstRequest.sqlCount).toBe(1)
	expect(secondRequest.sqlCount).toBe(2)
	expect(firstRequest.sqlDuration).toBeGreaterThanOrEqual(0)
	expect(secondRequest.sqlDuration).toBeGreaterThanOrEqual(0)

	const response = appendRequestTiming(
		new Response('ok', {
			headers: { 'Server-Timing': 'existing;dur=3' },
		}),
		firstRequest,
	)
	const serverTiming = response.headers.get('Server-Timing')!
	expect(serverTiming).toContain('existing;dur=3')
	expect(serverTiming).toContain('gt_cfg;dur=2.4')
	expect(serverTiming).toContain('gt_rl;dur=1.2')
	expect(serverTiming).toContain('gt_rr;dur=8.1')
	expect(serverTiming).toContain('gt_sql;dur=')
	expect(serverTiming).toContain('desc="n=1"')
	expect(serverTiming).not.toContain('query')
	expect(serverTiming).not.toContain('params')
})
