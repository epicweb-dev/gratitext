export function rewriteWorkerBundle(code: string) {
	return code
		.replace(/"\\0(node:[\w/]+)\?commonjs-external"/g, '"$1"')
}
