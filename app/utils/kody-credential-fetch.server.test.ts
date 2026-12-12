import { afterAll, expect, mock, spyOn, test } from 'bun:test'

const credential = mock(async (_key: 'twilio' | 'stripe') => ({
	fetch: async () => new Response(),
}))

await mock.module('kody:runtime', () => ({ credential }))

const { fetchTwilio } = await import('../../kody/credential-fetch.ts')

afterAll(() => {
	mock.restore()
})

test('sends Twilio requests with the credential placeholder and headers-only resolution', async () => {
	const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(
		new Response('ok', { status: 200 }),
	)
	const originalHeaders = new Headers({ 'x-test': 'preserved' })

	try {
		const response = await fetchTwilio(
			'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json',
			{
				method: 'POST',
				headers: originalHeaders,
				body: 'Body=test',
			},
		)

		expect(response.status).toBe(200)
		expect(fetch).toHaveBeenCalledTimes(1)
		const [url, init] = fetch.mock.calls[0]!
		expect(url).toBe(
			'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json',
		)
		const headers = new Headers(init?.headers)
		expect(headers.get('Authorization')).toBe(
			'{{secret:TWILIO_AUTH_HEADER}}',
		)
		expect(headers.get('x-kody-secret-resolution')).toBe('headers-only')
		expect(headers.get('x-test')).toBe('preserved')
		expect(originalHeaders.has('Authorization')).toBe(false)
		expect(credential).not.toHaveBeenCalled()
	} finally {
		fetch.mockRestore()
	}
})
