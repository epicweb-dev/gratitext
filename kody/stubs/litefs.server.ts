const info = { primaryInstance: 'kody', currentInstance: 'kody', currentIsPrimary: true }
export async function getInstanceInfo() {
	return info
}
export function getInstanceInfoSync() {
	return info
}
export async function getAllInstances() {
	return { kody: 'kody' }
}
export function getInternalInstanceDomain(instance: string) {
	return instance
}
export async function ensurePrimary() {
	return true
}
export async function ensureInstance(_instance: string) {
	return true
}
