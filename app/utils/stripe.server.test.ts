import { expect, mock, spyOn, test } from 'bun:test'

test('validates Stripe Checkout Sessions and logs only safe error fields', async () => {
	let response = new Response()
	const fetchStripe = mock(
		async (_url: string, _init: RequestInit) => response,
	)
	await mock.module('./credential-fetch.server.ts', () => ({ fetchStripe }))
	const { getCustomerIdFromSession } = await import('./stripe.server.ts')
	const owner = { userId: 'user-test-id', phoneNumber: '+1 (555) 555-0123' }

	try {
		await expect(
			getCustomerIdFromSession('../../subscriptions/sub_test_123', owner),
		).rejects.toMatchObject({ status: 400 })
		expect(fetchStripe).not.toHaveBeenCalled()

		response = new Response(
			JSON.stringify({
				customer: 'cus_test',
				client_reference_id: 'another-user',
				customer_details: { phone: null },
			}),
			{ status: 200, headers: { 'Content-Type': 'application/json' } },
		)
		await expect(
			getCustomerIdFromSession('cs_test_session123', owner),
		).rejects.toMatchObject({ status: 403 })

		response = new Response(
			JSON.stringify({
				customer: 'cus_test',
				client_reference_id: 'user-test-id',
				customer_details: { phone: '+1 555-555-0123' },
			}),
			{ status: 200, headers: { 'Content-Type': 'application/json' } },
		)
		await expect(
			getCustomerIdFromSession('cs_test_session123', owner),
		).resolves.toBe('cus_test')
		expect(fetchStripe.mock.calls.at(-1)?.[0]).toBe(
			'https://api.stripe.com/v1/checkout/sessions/cs_test_session123',
		)

		const consoleError = spyOn(console, 'error').mockImplementation(() => {})
		try {
			response = new Response(
				JSON.stringify({
					error: {
						code: 'invalid_request_error',
						type: 'api_error',
						message: 'private provider detail',
					},
				}),
				{ status: 400, headers: { 'Content-Type': 'application/json' } },
			)
			await expect(
				getCustomerIdFromSession('cs_test_session123', owner),
			).rejects.toThrow('Failed to retrieve session details')
			expect(consoleError).toHaveBeenCalledWith('Stripe request failed', {
				status: 400,
				code: 'invalid_request_error',
				type: 'api_error',
			})
			expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
				'private provider detail',
			)
		} finally {
			consoleError.mockRestore()
		}
	} finally {
		mock.restore()
	}
})
