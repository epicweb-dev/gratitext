export function getCookieName(name: string) {
	return `${process.env.KODY_COOKIE_PREFIX ?? ''}${name}`
}
