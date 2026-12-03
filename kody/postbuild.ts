import fs from 'node:fs/promises'

// Kody's server runtime rejects eval/new Function and non-literal import().
// The bundled vendor code only uses them in paths a prebuilt server never runs.
const serverEntry = new URL('../build-kody/server/index.js', import.meta.url)
let code = await fs.readFile(serverEntry, 'utf8')

// With every dependency bundled (ssr.noExternal), Tailwind also scans
// node_modules in the server graph, so the server build links a different
// stylesheet than the browser build serves. Point it at the browser's.
type ViteManifest = Record<string, { file: string; css?: Array<string> }>
async function readManifest(env: 'client' | 'server') {
	const file = new URL(`../build-kody/${env}/.vite/manifest.json`, import.meta.url)
	return JSON.parse(await fs.readFile(file, 'utf8')) as ViteManifest
}
const [client, server] = await Promise.all([readManifest('client'), readManifest('server')])
for (const [key, entry] of Object.entries(server)) {
	const serverCss = entry.file.endsWith('.css') ? [entry.file] : (entry.css ?? [])
	const clientEntry = client[key]
	if (!clientEntry) continue
	const clientCss = clientEntry.file.endsWith('.css') ? [clientEntry.file] : (clientEntry.css ?? [])
	serverCss.forEach((file, index) => {
		const match = clientCss[index]
		if (match && match !== file) code = code.replaceAll(file, match)
	})
}

await fs.writeFile(
	serverEntry,
	code
		// Rollup CJS interop leaves virtual ids for builtins that CJS deps require.
		.replace(/"\\0(node:[\w/]+)\?commonjs-external"/g, '"$1"')
		// lodash-style global lookup
		.replaceAll('Function("return this")()', 'globalThis')
		// React Router's lazy route-module loader; route modules are bundled statically.
		.replace(
			/\bimport\(([A-Za-z_$][\w$]*\.module)\)/g,
			'Promise.reject(new Error("Lazy route modules are not supported on the server"))',
		),
)
