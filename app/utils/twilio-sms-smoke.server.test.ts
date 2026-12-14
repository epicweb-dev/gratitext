import { createHmac } from 'node:crypto'
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test'
import { kodyMigrations } from '../../kody/migrations.ts'
import { migrateStorage } from './storage/migrate.server.ts'
import { SqliteStorage } from './storage/sqlite.server.ts'

const storage = new SqliteStorage(':memory:')
await migrateStorage(storage, kodyMigrations, { omitPragmaStatements: true })
await storage.sql(
	'CREATE TABLE "TwilioSmokeSetup" ("id" TEXT PRIMARY KEY, "endpoint" TEXT NOT NULL)',
)
await mock.module('./storage/sqlite.server.ts', () => ({ storage }))

const fixture = '+447700900927'
const fakeUrl =
	'https://kody.codes/@kentcdodds/webhooks/gratitext/twilio-sms/mock-endpoint'
function signature(url: string, encoded: string) {
	const fields = new URLSearchParams(encoded)
	fields.sort()
	return createHmac('sha1', 'local-test-key')
		.update(url + Array.from(fields, ([name, value]) => name + value).join(''))
		.digest('base64')
}

const sign = mock(
	async (input: {
		host: string
		algorithm: string
		payload: { url: string; body: string }
	}) => {
		expect(input.host).toBe('kody.codes')
		expect(input.algorithm).toBe('hmac-sha1')
		return signature(input.payload.url, input.payload.body)
	},
)
await mock.module('kody:runtime', () => ({
	credential: async (key: string) => {
		expect(key).toBe('twilio')
		return { sign }
	},
}))
const { default: smoke } = await import('../../kody/twilio-sms-smoke.ts')
const { handleSmsWebhook } = await import('./sms-webhook.server.ts')
const confirm = { confirm: 'gratitext-signed-fixture-only' }

afterEach(() => mock.restore())
afterAll(() => storage.close())

const fixtureRows = async () =>
	(
		await storage.sql('SELECT "id" FROM "OptOut" WHERE "phoneNumber" = ?', [
			fixture,
		])
	).rows
const stageEndpoint = (url = fakeUrl) =>
	storage.sql(
		'INSERT INTO "TwilioSmokeSetup" ("id", "endpoint") VALUES (?, ?)',
		['twilio-sms', url],
	)

function mockIngress(failStart = false) {
	const statuses: number[] = []
	const stub = async (...[url, options]: Parameters<typeof fetch>) => {
		const request = new Request(url, options)
		expect(request.url).toBe(fakeUrl)
		expect(options?.redirect).toBe('error')
		const body = await request.clone().text()
		const method = new URLSearchParams(body).get('Body')
		const matches =
			request.headers.get('X-Twilio-Signature') === signature(request.url, body)
		const response = !matches
			? new Response(null, { status: 401 })
			: failStart && method === 'START'
				? new Response(null, { status: 503 })
				: await handleSmsWebhook(request)
		statuses.push(response.status)
		return response
	}
	spyOn(globalThis, 'fetch').mockImplementation(
		Object.assign(stub, { preconnect: () => {} }),
	)
	return statuses
}

test('signs the reserved STOP and START, rejects the mismatched signature, and consumes the setup', async () => {
	await stageEndpoint()
	const statuses = mockIngress()
	expect(await smoke(confirm)).toMatchObject({
		pass: true,
		stage: 'complete',
		cleaned: true,
		results: { stop: 200, invalid: 401, start: 200 },
	})
	expect(statuses).toEqual([200, 401, 200])
	expect(await fixtureRows()).toEqual([])
	expect(await smoke(confirm)).toMatchObject({
		pass: false,
		stage: 'one-shot-setup',
	})
})

test('cleans the fixture even when valid START fails', async () => {
	await stageEndpoint()
	expect(mockIngress(true)).toEqual([])
	expect(await smoke(confirm)).toMatchObject({
		pass: false,
		stage: 'signed-start',
		cleaned: true,
	})
	expect(await fixtureRows()).toEqual([])
})

test('refuses an unexpected destination or pre-existing opt-out without sending or mutating it', async () => {
	const statuses = mockIngress()
	await stageEndpoint(
		'https://example.test/@kentcdodds/webhooks/gratitext/twilio-sms/fixture',
	)
	expect(await smoke(confirm)).toMatchObject({
		pass: false,
		stage: 'endpoint-validation',
	})
	await stageEndpoint()
	await storage.sql(
		'INSERT INTO "OptOut" ("id", "phoneNumber", "updatedAt") VALUES (?, ?, ?)',
		['pre-existing', fixture, new Date().toISOString()],
	)
	expect(await smoke(confirm)).toMatchObject({
		pass: false,
		stage: 'fixture-preflight',
	})
	expect(await fixtureRows()).toEqual([{ id: 'pre-existing' }])
	expect(statuses).toEqual([])
})
