import { credential } from 'kody:runtime'

function headersOnly(init: RequestInit) {
	if (init.body == null) return init
	const headers = new Headers(init.headers)
	headers.set('x-kody-secret-resolution', 'headers-only')
	return { ...init, headers }
}

export async function fetchTwilio(url: string, init: RequestInit) {
	return (await credential('twilio')).fetch(url, headersOnly(init))
}

export async function fetchStripe(url: string, init: RequestInit) {
	return (await credential('stripe')).fetch(url, headersOnly(init))
}
