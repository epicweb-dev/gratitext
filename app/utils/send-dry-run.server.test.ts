import { expect, mock, test } from 'bun:test'
import { kodyMigrations } from '../../kody/migrations.ts'
import { migrateStorage } from './storage/migrate.server.ts'
import { SqliteStorage } from './storage/sqlite.server.ts'
import { type SqlBatchEntry, type SqlParams } from './storage/types.ts'

const environmentKeys = [
	'NODE_ENV',
	'KODY_COOKIE_PREFIX',
	'SESSION_SECRET',
	'HONEYPOT_SECRET',
	'STRIPE_BASIC_PRODUCT',
	'STRIPE_PREMIUM_PRODUCT',
	'STRIPE_BASIC_PAYMENT_LINK',
	'STRIPE_PREMIUM_PAYMENT_LINK',
	'TWILIO_SID',
	'TWILIO_TOKEN',
	'SMS_LIVE',
	'DATABASE_PATH',
] as const

test('Kody SMS send dry run claims, uses a stub, and cleans its fixtures', async () => {
	const storage = new SqliteStorage(':memory:')
	const config = new Map<string, string>()
	const packageStorage = {
		sql: (query: string, params?: SqlParams) => storage.sql(query, params),
		sqlBatch: (entries: SqlBatchEntry[]) => storage.sqlBatch(entries),
		get: async (key: string) => config.get(key) ?? null,
		set: async (key: string, value: string) => {
			config.set(key, value)
		},
	}
	const previousEnvironment = new Map(
		environmentKeys.map((key) => [key, process.env[key]]),
	)
	await mock.module('kody:runtime', () => ({
		packageContext: { cookiePrefix: 'dry-run-test' },
		packageStorage: () => packageStorage,
	}))
	await mock.module('./storage/sqlite.server.ts', () => ({ storage }))

	try {
		process.env.DATABASE_PATH = ':memory:'
		await migrateStorage(storage, kodyMigrations, {
			omitPragmaStatements: true,
		})
		for (const key of environmentKeys) delete process.env[key]

		const { default: sendDryRun } = await import('../../kody/send-dry-run.ts')
		const result = await sendDryRun({ confirm: 'send-dry-run-no-sms' })

		expect(result.pass).toBe(true)
		expect(result.steps.A.pass).toBe(true)
		expect(result.steps.B.pass).toBe(true)
		expect(result.steps.C.pass).toBe(true)
		expect(result.steps.D.pass).toBe(true)
		expect(result.steps.E.pass).toBe(true)
		expect(result.stubCalls).toBe(2)
		expect(result.cleanup.remaining).toBe(0)
	} finally {
		storage.close()
		mock.restore()
		for (const key of environmentKeys) {
			const value = previousEnvironment.get(key)
			if (value === undefined) Reflect.deleteProperty(process.env, key)
			else Reflect.set(process.env, key, value)
		}
	}
})
