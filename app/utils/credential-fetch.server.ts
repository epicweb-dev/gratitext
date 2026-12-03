function requiredEnv(name: string) {
	const value = process.env[name]
	if (!value) throw new Error(`${name} is required for this feature.`)
	return value
}

export async function fetchTwilio(
	url: string,
	init: RequestInit,
): Promise<Response> {
	const headers = new Headers(init.headers)
	headers.set(
		'Authorization',
		`Basic ${btoa(`${requiredEnv('TWILIO_SID')}:${requiredEnv('TWILIO_TOKEN')}`)}`,
	)
	return fetch(url, { ...init, headers })
}

export async function fetchStripe(
	url: string,
	init: RequestInit,
): Promise<Response> {
	const headers = new Headers(init.headers)
	headers.set('Authorization', `Bearer ${requiredEnv('STRIPE_SECRET_KEY')}`)
	return fetch(url, { ...init, headers })
}
