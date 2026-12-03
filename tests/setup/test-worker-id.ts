import { threadId } from 'node:worker_threads'

export const testWorkerId = `${process.env.BUN_TEST_WORKER_ID ?? process.env.VITEST_POOL_ID ?? '0'}-${process.pid}-${threadId}`
