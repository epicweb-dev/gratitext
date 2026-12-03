import { createCookieSessionStorage } from 'react-router'
import { getCookieName } from './cookie-name.server.ts'

type SessionStorage = ReturnType<
	typeof createCookieSessionStorage<Record<string, any>>
>
let storage: SessionStorage | undefined

function getStorage() {
	if (storage) return storage
	storage = createCookieSessionStorage<Record<string, any>>({
		cookie: {
			name: getCookieName('en_session'),
			sameSite: 'lax',
			path: '/',
			httpOnly: true,
			secrets: (process.env.SESSION_SECRET ?? '').split(',').filter(Boolean),
			secure: process.env.NODE_ENV === 'production',
		},
	})
	const commitSession = storage.commitSession.bind(storage)
	storage.commitSession = async (...args) => {
		const [session, options] = args
		if (options?.expires) session.set('expires', options.expires)
		if (options?.maxAge) {
			session.set('expires', new Date(Date.now() + options.maxAge * 1000))
		}
		const expires = session.has('expires')
			? new Date(session.get('expires'))
			: undefined
		return commitSession(session, { ...options, expires })
	}
	return storage
}

export const authSessionStorage = new Proxy({} as SessionStorage, {
	get(_target, property) {
		const value = Reflect.get(getStorage(), property)
		return typeof value === 'function' ? value.bind(getStorage()) : value
	},
})
