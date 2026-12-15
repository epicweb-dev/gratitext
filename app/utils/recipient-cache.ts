import { QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { type ShouldRevalidateFunction, useRevalidator } from 'react-router'

type Scope = { userId: string; timeZone: string }
type Resource = 'list' | 'recipient' | 'thread' | 'history'
const staleTime = 15_000
let browserCache: { scope: Scope; client: QueryClient } | undefined

export function clearRecipientCache() {
	browserCache?.client.clear()
	browserCache = undefined
}

export const revalidateAppShell: ShouldRevalidateFunction = ({
	currentUrl,
	nextUrl,
	formMethod,
	defaultShouldRevalidate,
}) => {
	const isAccountPage = (url: URL) =>
		/^\/(recipients|settings)(\/|$)/.test(url.pathname)
	if (
		browserCache &&
		(!formMethod || formMethod.toUpperCase() === 'GET') &&
		currentUrl.href !== nextUrl.href &&
		isAccountPage(currentUrl) &&
		isAccountPage(nextUrl)
	) {
		return false
	}
	return defaultShouldRevalidate
}

export function useRecipientCacheScope(
	userId: string | undefined,
	timeZone: string,
) {
	const { revalidate } = useRevalidator()
	useEffect(() => {
		if (!userId) return clearRecipientCache()
		if (
			browserCache?.scope.userId !== userId ||
			browserCache.scope.timeZone !== timeZone
		) {
			clearRecipientCache()
			browserCache = {
				scope: { userId, timeZone },
				client: new QueryClient({
					defaultOptions: {
						queries: { gcTime: 120_000, staleTime, retry: false },
					},
				}),
			}
		}
		const refresh = () => {
			if (!browserCache) return
			void browserCache.client.invalidateQueries({ refetchType: 'none' })
			void revalidate()
		}
		window.addEventListener('focus', refresh)
		window.addEventListener('online', refresh)
		return () => {
			window.removeEventListener('focus', refresh)
			window.removeEventListener('online', refresh)
		}
	}, [userId, timeZone, revalidate])
}

function cacheKey(scope: Scope, resource: Resource, id = '', search = '') {
	const params = new URLSearchParams(search)
	return [
		scope.userId,
		scope.timeZone,
		resource,
		id,
		...(resource === 'thread' || resource === 'history'
			? ['search', 'startDate', 'endDate', 'cursor'].map(
					(key) => params.get(key) ?? '',
				)
			: []),
	]
}

export function readRecipientCache<T>(
	resource: Resource,
	id: string | undefined,
	search: string,
	queryFn: () => Promise<T>,
) {
	const cache = browserCache
	if (!cache) return queryFn()
	return cache.client.fetchQuery({
		queryKey: cacheKey(cache.scope, resource, id, search),
		queryFn,
	})
}

export function useSeedRecipientCache<T>(
	resource: Resource,
	id: string | undefined,
	search: string,
	data: T,
) {
	useEffect(() => {
		// Parent effects can run after child effects on the initial SSR mount.
		const seed = () => {
			const cache = browserCache
			if (cache) {
				const key = cacheKey(cache.scope, resource, id, search)
				cache.client.setQueryData(key, data)
			}
		}
		queueMicrotask(seed)
	}, [resource, id, search, data])
}

export async function fetchRecipientResource<T>(
	resource: Resource,
	id = '',
	search = '',
	signal?: AbortSignal,
): Promise<T> {
	const params = new URLSearchParams(search)
	params.set('resource', resource)
	if (id) params.set('recipientId', id)
	const response = await fetch(`/resources/recipient-data?${params}`, {
		signal,
	})
	if (response.redirected || response.status === 401) {
		clearRecipientCache()
		throw new Error('Your session has expired')
	}
	if (!response.ok) throw new Error('Unable to load recipient data')
	return response.json() as Promise<T>
}

export function prefetchRecipient(
	resource: Resource,
	id?: string,
	search = '',
) {
	const cache = browserCache
	if (!cache) return
	void cache.client.prefetchQuery({
		queryKey: cacheKey(cache.scope, resource, id, search),
		queryFn: ({ signal }) =>
			fetchRecipientResource(resource, id, search, signal),
	})
}

export function isInlineQueueSubmission({
	formAction,
	formData,
}: Parameters<ShouldRevalidateFunction>[0]) {
	return (
		/^\/recipients\/[^/]+\/new\/?$/.test(
			new URL(formAction ?? '/', 'https://localhost').pathname,
		) && formData?.get('inline') === 'yes'
	)
}

export const revalidateRecipientCache: ShouldRevalidateFunction = (args) => {
	if (args.formMethod && args.formMethod.toUpperCase() !== 'GET') {
		const client = browserCache?.client
		const filters = isInlineQueueSubmission(args)
			? {
					predicate: (query: { queryKey: readonly unknown[] }) =>
						query.queryKey[2] !== 'recipient',
				}
			: {}
		void client?.cancelQueries(filters)
		void client?.invalidateQueries({ ...filters, refetchType: 'none' })
	}
	return args.defaultShouldRevalidate
}
