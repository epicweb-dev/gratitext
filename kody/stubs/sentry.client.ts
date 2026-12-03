export function captureException(error: unknown) {
	void error
}

export function withScope(
	callback: (scope: { setContext: (...args: Array<unknown>) => void }) => void,
) {
	void callback
}
