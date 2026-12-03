import { cachified as baseCachified, type CachifiedOptions } from '@epic-web/cachified'
import { LRUCache } from 'lru-cache'

const lru = new LRUCache<string, any>({ max: 5000 })

export const lruCache = {
	name: 'app-memory-cache',
	set: (key: string, value: any) => lru.set(key, value),
	get: (key: string) => lru.get(key),
	delete: (key: string) => lru.delete(key),
}

export const cache = lruCache

export async function getAllCacheKeys(_limit: number) {
	return { sqlite: [] as string[], lru: [...lru.keys()] }
}

export async function searchCacheKeys(search: string, _limit: number) {
	return { sqlite: [] as string[], lru: [...lru.keys()].filter((k) => k.includes(search)) }
}

export async function cachified<Value>(options: Omit<CachifiedOptions<Value>, 'cache'> & { cache?: any }) {
	return baseCachified({ cache, ...options } as CachifiedOptions<Value>)
}
