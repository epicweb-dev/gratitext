import * as cookie from 'cookie'
import { getCookieName } from './cookie-name.server.ts'

export type Theme = 'light' | 'dark'

export function getTheme(request: Request): Theme | null {
	const cookieHeader = request.headers.get('cookie')
	const parsed = cookieHeader
		? cookie.parse(cookieHeader)[getCookieName('en_theme')]
		: 'light'
	if (parsed === 'light' || parsed === 'dark') return parsed
	return null
}

export function setTheme(theme: Theme | 'system') {
	if (theme === 'system') {
		return cookie.serialize(getCookieName('en_theme'), '', { path: '/', maxAge: -1 })
	} else {
		return cookie.serialize(getCookieName('en_theme'), theme, { path: '/', maxAge: 31536000 })
	}
}
