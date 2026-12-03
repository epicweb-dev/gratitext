export function captureException(error: unknown) {
	console.error(error)
}

export function withScope(callback: (scope: { setContext: (...args: Array<unknown>) => void }) => void) {
	callback({ setContext: () => {} })
}
