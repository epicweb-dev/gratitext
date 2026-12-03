import { credential } from 'kody:runtime'

export async function fetchTwilio(url: string, init: RequestInit) {
	return (await credential('twilio')).fetch(url, init)
}

export async function fetchStripe(url: string, init: RequestInit) {
	return (await credential('stripe')).fetch(url, init)
}
