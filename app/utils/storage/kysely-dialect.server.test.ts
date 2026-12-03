import { expect, test } from 'bun:test'
import { parseRow, toSqlValue } from './kysely-dialect.ts'

test('writes Date parameters as ISO text', () => {
	expect(toSqlValue(new Date('2026-12-02T22:29:14.468Z'))).toBe(
		'2026-12-02T22:29:14.468Z',
	)
})

test('parses numeric, digit-string, and ISO DateTime values', () => {
	const expected = new Date('2026-12-02T22:29:14.468Z').getTime()
	for (const stored of [
		expected,
		String(expected),
		'2026-12-02T22:29:14.468+00:00',
	]) {
		const parsed = parseRow({ sentAt: stored }).sentAt
		expect(parsed).toBeInstanceOf(Date)
		expect((parsed as Date).getTime()).toBe(expected)
	}
})
