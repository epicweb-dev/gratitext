import { credential } from 'kody:runtime'

function headersOnly(init: RequestInit) {
	if (init.body == null) return init
	const headers = new Headers(init.headers)
	headers.set('x-kody-secret-resolution', 'headers-only')
	return { ...init, headers }
}

export async function fetchTwilio(url: string, init: RequestInit) {
	init = headersOnly(init ?? {})
	const headers = new Headers(init.headers)
	headers.set('Authorization', '{{secret:TWILIO_AUTH_HEADER}}')
	return fetch(url, { ...init, headers })
}

export async function fetchStripe(url: string, init: RequestInit) {
	return (await credential('stripe')).fetch(url, headersOnly(init))
}
