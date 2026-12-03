export function captureException(error: unknown) {
	void error
}

export function init() {}

export function reactRouterTracingIntegration() {
	return {}
}

export function replayIntegration() {
	return {}
}

export function browserProfilingIntegration() {
	return {}
}

export function withScope(
	callback: (scope: { setContext: (...args: Array<unknown>) => void }) => void,
) {
	void callback
}
