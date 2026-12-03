export function rewriteWorkerBundle(code: string) {
	return code
		.replace(/"\\0(node:[\w/]+)\?commonjs-external"/g, '"$1"')
		.replaceAll('Function("return this")()', 'globalThis')
		.replace(
			/\bimport\(\$\{JSON\.stringify\([^)]*\)\}\)/g,
			'Promise.reject(new Error("Lazy route modules are not supported on the server"))',
		)
		.replace(
			/\bimport\([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\)/g,
			'Promise.reject(new Error("Lazy route modules are not supported on the server"))',
		)
}
