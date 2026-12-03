import * as cookie from 'cookie'
import { getCookieName } from './cookie-name.server.ts'

const key = 'redirectTo'
export const destroyRedirectToHeader = () =>
	cookie.serialize(getCookieName(key), '', { maxAge: -1 })

export function getRedirectCookieHeader(redirectTo?: string) {
	return redirectTo && redirectTo !== '/'
		? cookie.serialize(getCookieName(key), redirectTo, { maxAge: 60 * 10 })
		: null
}

export function getRedirectCookieValue(request: Request) {
	const rawCookie = request.headers.get('cookie')
	const parsedCookies = rawCookie ? cookie.parse(rawCookie) : {}
	const redirectTo = parsedCookies[getCookieName(key)]
	return redirectTo || null
}
