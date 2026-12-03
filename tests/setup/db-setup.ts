import path from 'node:path'
import { beforeEach } from 'bun:test'
import fsExtra from 'fs-extra'
import { sqliteStorage } from '#app/utils/storage/sqlite.server.ts'
import { cleanupDb, seedAccessControl } from '#tests/db-utils.ts'
import { testWorkerId } from './test-worker-id.ts'

const databaseFile = `./tests/prisma/data.${testWorkerId}.db`
const databasePath = path.join(process.cwd(), databaseFile)
process.env.DATABASE_PATH = databasePath

const cacheDatabaseFile = `./tests/prisma/cache.${testWorkerId}.db`
const cacheDatabasePath = path.join(process.cwd(), cacheDatabaseFile)
process.env.CACHE_DATABASE_PATH = cacheDatabasePath

beforeEach(async () => {
	await cleanupDb()
	await seedAccessControl()
})

process.on('exit', () => {
	sqliteStorage.close()
	fsExtra.removeSync(databasePath)
})
