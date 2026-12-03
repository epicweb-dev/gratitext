import path from 'node:path'
import { type spyOn as spyOnType } from 'bun:test'
import fsExtra from 'fs-extra'
import 'dotenv/config'
import { testWorkerId } from './test-worker-id.ts'

const databaseFile = `./tests/prisma/data.${testWorkerId}.db`
const cacheDatabaseFile = `./tests/prisma/cache.${testWorkerId}.db`
process.env.NODE_ENV = 'test'
process.env.DATABASE_PATH = path.join(process.cwd(), databaseFile)
process.env.CACHE_DATABASE_PATH = path.join(process.cwd(), cacheDatabaseFile)
const databasePath = path.join(process.cwd(), databaseFile)

await fsExtra.ensureDir(path.join(process.cwd(), 'tests/prisma'))
await import('#app/utils/env.server.ts')
const { BASE_DATABASE_PATH, setup } = await import('./global-setup.ts')
// we need these to be imported first 👆

await setup()
await fsExtra.copyFile(BASE_DATABASE_PATH, databasePath)
await fsExtra.remove(BASE_DATABASE_PATH)
await import('./db-setup.ts')

const { afterEach, beforeEach, spyOn } = await import('bun:test')
const { server } = await import('#tests/mocks/index.ts')
await import('./custom-matchers.ts')

afterEach(() => server.resetHandlers())
export let consoleError: ReturnType<typeof spyOnType>

beforeEach(() => {
	const originalConsoleError = console.error
	consoleError = spyOn(console, 'error')
	consoleError.mockImplementation(
		(...args: Parameters<typeof console.error>) => {
			originalConsoleError(...args)
			throw new Error(
				'Console error was called. Call consoleError.mockImplementation(() => {}) if this is expected.',
			)
		},
	)
})
