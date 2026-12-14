import { expect, mock, test } from 'bun:test'
import { TABLES } from '../../kody/data-tables.ts'
import {
	rollbackDelta,
	snapshotRows,
} from '../../scripts/gratitext-rollback.ts'

test('rollback snapshots page Kody tables in primary key order', async () => {
	const firstPage = Array.from({ length: 200 }, (_, index) => ({
		id: String(index),
	}))
	const read = mock(async (query: string) => {
		if (query === 'SELECT * FROM "Message" ORDER BY "id" LIMIT 200 OFFSET 0')
			return firstPage
		if (query === 'SELECT * FROM "Message" ORDER BY "id" LIMIT 200 OFFSET 200')
			return [{ id: 'last' }]
		return []
	})
	const snapshot = await snapshotRows(read)
	expect(snapshot.Message).toEqual([...firstPage, { id: 'last' }])
	expect(read).toHaveBeenCalledWith(
		'SELECT * FROM "_RoleToUser" ORDER BY "A", "B" LIMIT 200 OFFSET 0',
	)
	expect(snapshot.OptOut).toEqual([])
})

test('rollback delta accounts for inserts, updates, deletions and composite keys', () => {
	const empty = Object.fromEntries(TABLES.map(({ name }) => [name, []]))
	const beforeMessage = { id: 'sent', sentAt: null }
	const afterMessage = { id: 'sent', sentAt: '2025-01-01T00:00:00.000Z' }
	const addedNumber = { id: 'stop', phoneNumber: '+15005550006' }
	const removedNumber = { id: 'start', phoneNumber: '+15005550001' }
	const previousRole = { A: 'role', B: 'person' }
	const nextRole = { A: 'role', B: 'someone-else' }
	const unchanged = { id: 'unchanged', sentAt: null }
	const before = {
		...empty,
		Message: [beforeMessage, unchanged],
		OptOut: [removedNumber],
		_RoleToUser: [previousRole],
	}
	const after = {
		...empty,
		Message: [{ sentAt: null, id: 'unchanged' }, afterMessage],
		OptOut: [addedNumber],
		_RoleToUser: [nextRole],
	}
	const delta = rollbackDelta(before, after)
	expect(delta.Message).toEqual({
		inserted: [],
		updated: [{ before: beforeMessage, after: afterMessage }],
		deleted: [],
	})
	expect(delta.OptOut).toEqual({
		inserted: [addedNumber],
		updated: [],
		deleted: [removedNumber],
	})
	expect(delta._RoleToUser).toEqual({
		inserted: [nextRole],
		updated: [],
		deleted: [previousRole],
	})
	expect(() => rollbackDelta(before, {})).toThrow('Missing table in snapshot')
})

test('Stripe cutover probe returns only status without touching package storage', async () => {
	const fetch = mock(
		async () => new Response('private subscription data', { status: 200 }),
	)
	const packageStorage = mock(() => {
		throw new Error('unexpected storage access')
	})
	await mock.module('kody:runtime', () => ({
		credential: async (key: string) => {
			expect(key).toBe('stripe')
			return { fetch }
		},
		packageStorage,
	}))
	const { default: configSet } = await import('../../kody/config-set.ts')
	expect(await configSet({ probeStripe: true })).toEqual({ status: 200 })
	expect(fetch).toHaveBeenCalledWith(
		'https://api.stripe.com/v1/subscriptions?limit=1',
		{},
	)
	expect(packageStorage).not.toHaveBeenCalled()
})
