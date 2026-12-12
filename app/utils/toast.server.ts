import { createId as cuid } from '@paralleldrive/cuid2'
import { createCookieSessionStorage, redirect } from 'react-router'
import { z } from 'zod'
import { combineHeaders } from './misc.tsx'
import { getCookieName } from './cookie-name.server.ts'

export const toastKey = 'toast'

const ToastSchema = z.object({
	description: z.string(),
	id: z.string().default(() => cuid()),
	title: z.string().optional(),
	type: z.enum(['message', 'success', 'error']).default('message'),
})

export type Toast = z.infer<typeof ToastSchema>
export type ToastInput = z.input<typeof ToastSchema>

type ToastSessionStorage = ReturnType<
	typeof createCookieSessionStorage<Record<string, any>>
>
let storage: ToastSessionStorage | undefined

function getStorage() {
	storage ??= createCookieSessionStorage<Record<string, any>>({
		cookie: {
		name: getCookieName('en_toast'),
		sameSite: 'lax',
		path: '/',
		httpOnly: true,
		secrets: (process.env.SESSION_SECRET ?? '').split(',').filter(Boolean),
		secure: process.env.NODE_ENV === 'production',
		},
	})
	return storage
}

export const toastSessionStorage = new Proxy(
	{} as ToastSessionStorage,
	{
		get(_target, property) {
			const value = Reflect.get(getStorage(), property)
			return typeof value === 'function' ? value.bind(getStorage()) : value
		},
	},
)

export async function redirectWithToast(
	url: string,
	toast: ToastInput,
	init?: ResponseInit,
) {
	return redirect(url, {
		...init,
		headers: combineHeaders(init?.headers, await createToastHeaders(toast)),
	})
}

export async function createToastHeaders(toastInput: ToastInput) {
	const session = await toastSessionStorage.getSession()
	const toast = ToastSchema.parse(toastInput)
	session.flash(toastKey, toast)
	const cookie = await toastSessionStorage.commitSession(session)
	return new Headers({ 'set-cookie': cookie })
}

export async function getToast(request: Request) {
	const cookie = request.headers.get('cookie')
	if (!cookie) return { toast: null, headers: null }
	const session = await toastSessionStorage.getSession(cookie)
	const result = ToastSchema.safeParse(session.get(toastKey))
	const toast = result.success ? result.data : null
	return {
		toast,
		headers: toast
			? new Headers({
					'set-cookie': await toastSessionStorage.destroySession(session),
				})
			: null,
	}
}
