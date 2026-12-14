import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test'
import { kodyMigrations } from '../../kody/migrations.ts'
import { type ScheduledTextWorkflow } from './scheduled-texts.server.ts'
import { migrateStorage } from './storage/migrate.server.ts'
import { SqliteStorage } from './storage/sqlite.server.ts'

const storage = new SqliteStorage(':memory:')
await migrateStorage(storage, kodyMigrations, { omitPragmaStatements: true })
await mock.module('./storage/sqlite.server.ts', () => ({ storage }))
const { db } = await import('./db.server.ts')
const { enqueueScheduledTexts, runScheduledText } =
	await import('./scheduled-texts.server.ts')

const testEnv = {
	KODY_BUILD: 'true',
	SMS_LIVE: 'true',
	TWILIO_SID: 'test-account',
	TWILIO_TOKEN: 'test-token',
	STRIPE_SECRET_KEY: 'test-key',
	STRIPE_BASIC_PRODUCT: 'basic',
	STRIPE_PREMIUM_PRODUCT: 'premium',
}
const originalEnv = Object.fromEntries(
	Object.keys(testEnv).map((key) => [key, process.env[key]]),
)
const beforeSlot = new Date('2030-01-01T11:40:00Z')
const slot = new Date('2030-01-01T12:00:00Z')
let fixtureNumber = 0

afterEach(() => {
	mock.restore()
	for (const [key, value] of Object.entries(originalEnv)) {
		if (value === undefined) delete process.env[key]
		else process.env[key] = value
	}
})
afterAll(() => storage.close())

async function fixture() {
	Object.assign(process.env, testEnv)
	const id = crypto.randomUUID()
	const phoneNumber = `+1500555000${++fixtureNumber}`
	const scoped = { now: beforeSlot, recipientId: id }
	const messageId = `${id}-message`
	await db
		.insertInto('User')
		.values({
			id,
			username: id,
			phoneNumber,
			stripeId: id,
			updatedAt: beforeSlot,
		})
		.execute()
	await db
		.insertInto('Recipient')
		.values({
			id,
			userId: id,
			name: 'Fixture',
			phoneNumber,
			verified: true,
			scheduleCron: '0 12 * * *',
			timeZone: 'UTC',
			updatedAt: beforeSlot,
		})
		.execute()
	await db
		.insertInto('Message')
		.values({
			id: messageId,
			recipientId: id,
			content: 'Fixture body',
			order: 0,
			createdAt: beforeSlot,
			updatedAt: beforeSlot,
		})
		.execute()
	await db
		.insertInto('SourceNumber')
		.values({
			id: 'fixture-source',
			phoneNumber: '+15005550001',
			updatedAt: beforeSlot,
		})
		.onConflict((conflict) => conflict.doNothing())
		.execute()
	const workflows = new Map<string, ScheduledTextWorkflow>()
	const create = mock(async (input: ScheduledTextWorkflow) =>
		workflows.set(input.idempotencyKey, input),
	)
	await enqueueScheduledTexts(create, scoped)
	const initial = [...workflows.values()][0]!
	const getClaim = () =>
		db
			.selectFrom('SendClaim')
			.selectAll()
			.where('messageId', '=', messageId)
			.executeTakeFirst()
	return {
		id,
		phoneNumber,
		messageId,
		workflows,
		create,
		scoped,
		initial,
		getClaim,
	}
}

function mockProviders(
	post: () => Response,
	lookup = () => Response.json({ messages: [] }),
) {
	const send = mock(post)
	const reconcile = mock(lookup)
	const fetchStub = async (...[input, init]: Parameters<typeof fetch>) => {
		const url = new URL(String(input))
		if (
			url.hostname === 'api.stripe.com' &&
			url.pathname === '/v1/subscriptions'
		) {
			return Response.json({
				data: [
					{
						cancel_at: null,
						items: { data: [{ plan: { product: 'premium' } }] },
					},
				],
			})
		}
		if (
			url.hostname === 'api.twilio.com' &&
			url.pathname.endsWith('/Messages.json')
		) {
			return init?.method === 'POST' ? send() : reconcile()
		}
		throw new Error('Unexpected fetch in fixture')
	}
	spyOn(globalThis, 'fetch').mockImplementation(
		Object.assign(fetchStub, { preconnect: () => {} }),
	)
	return { send, reconcile }
}

test('look-ahead uses a stable key and concurrent workflow runs claim once', async () => {
	const f = await fixture()
	const { send } = mockProviders(() =>
		Response.json({
			sid: 'SMfixture',
			status: 'queued',
			error_code: null,
			error_message: null,
		}),
	)
	await enqueueScheduledTexts(f.create, f.scoped)
	expect(f.workflows.size).toBe(1)
	expect(f.create).toHaveBeenCalledTimes(2)
	expect(f.initial).toMatchObject({
		exportName: './scheduled-text',
		runAt: slot.toISOString(),
		safeToRepeat: true,
	})
	const results = await Promise.all([
		runScheduledText(f.initial.params, slot),
		runScheduledText(f.initial.params, slot),
	])
	expect(results).toContainEqual({ status: 'success' })
	expect(send).toHaveBeenCalledTimes(1)
	expect(await f.getClaim()).toMatchObject({
		status: 'sent',
		twilioSid: 'SMfixture',
	})
})

test('ambiguity never triggers a second POST; a positive match resolves the existing claim', async () => {
	const f = await fixture()
	const claimedAt = new Date(Date.now() - 180_000)
	let messages: unknown[] = []
	const { send, reconcile } = mockProviders(
		() => new Response(null, { status: 503 }),
		() => Response.json({ messages }),
	)
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'pending-reconciliation',
	})
	const claim = await f.getClaim()
	expect(claim?.status).toBe('pending')
	await db
		.updateTable('SendClaim')
		.set({ claimedAt })
		.where('key', '=', claim!.key)
		.execute()
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'pending-reconciliation',
	})
	expect(reconcile).toHaveBeenCalledTimes(1)
	messages = [
		{
			sid: 'SMreconciled',
			body: 'Fixture body',
			date_created: claimedAt.toUTCString(),
		},
	]
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'stale',
	})
	expect(await f.getClaim()).toMatchObject({
		status: 'sent',
		twilioSid: 'SMreconciled',
	})
	expect(send).toHaveBeenCalledTimes(1)
})

test('reschedule invalidates the old run and enqueues a new slot; deletion invalidates the replacement', async () => {
	const f = await fixture()
	const { send } = mockProviders(() => {
		throw new Error('unexpected SMS')
	})
	await db
		.updateTable('Recipient')
		.set({ scheduleCron: '5 12 * * *' })
		.where('id', '=', f.id)
		.execute()
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'stale',
	})
	await enqueueScheduledTexts(f.create, f.scoped)
	const replacement = [...f.workflows.values()][1]!
	expect(replacement.idempotencyKey).not.toBe(f.initial.idempotencyKey)
	expect(replacement.runAt).toBe('2030-01-01T12:05:00.000Z')
	await db.deleteFrom('Message').where('id', '=', f.messageId).execute()
	expect(
		await runScheduledText(replacement.params, new Date(replacement.runAt)),
	).toEqual({ status: 'stale' })
	expect(send).not.toHaveBeenCalled()
	expect(await f.getClaim()).toBeUndefined()
})

test('opt-out and disabled SMS prevent claims and sends', async () => {
	const f = await fixture()
	const { send } = mockProviders(() => {
		throw new Error('unexpected SMS')
	})
	await db
		.insertInto('OptOut')
		.values({
			id: f.id,
			phoneNumber: f.phoneNumber,
			updatedAt: slot,
		})
		.execute()
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'error',
	})
	expect(await f.getClaim()).toBeUndefined()
	delete process.env.SMS_LIVE
	const enqueue = mock(async () => {})
	expect(await enqueueScheduledTexts(enqueue, f.scoped)).toEqual({
		submitted: 0,
		failed: 0,
	})
	expect(await runScheduledText(f.initial.params, slot)).toEqual({
		status: 'disabled',
	})
	expect(enqueue).not.toHaveBeenCalled()
	expect(send).not.toHaveBeenCalled()
})
