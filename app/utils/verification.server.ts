import { createCookieSessionStorage } from 'react-router'
import { getCookieName } from './cookie-name.server.ts'

type VerificationSessionStorage = ReturnType<
	typeof createCookieSessionStorage<Record<string, any>>
>
let storage: VerificationSessionStorage | undefined

function getStorage() {
	storage ??= createCookieSessionStorage<Record<string, any>>({
		cookie: {
		name: getCookieName('en_verification'),
		sameSite: 'lax', // CSRF protection is advised if changing to 'none'
		path: '/',
		httpOnly: true,
		maxAge: 60 * 10, // 10 minutes
		secrets: (process.env.SESSION_SECRET ?? '').split(',').filter(Boolean),
		secure: process.env.NODE_ENV === 'production',
		},
	})
	return storage
}

export const verifySessionStorage = new Proxy(
	{} as VerificationSessionStorage,
	{
		get(_target, property) {
			const value = Reflect.get(getStorage(), property)
			return typeof value === 'function' ? value.bind(getStorage()) : value
		},
	},
)
