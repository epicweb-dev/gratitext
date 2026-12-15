import { workflows } from 'kody:runtime'
import { z } from 'zod'
import {
	enqueueScheduledTexts,
	runScheduledText,
} from '../app/utils/scheduled-texts.server.ts'
import { loadKodyConfig } from './env.ts'

const inputSchema = z.object({
	recipientId: z.string().min(1),
	messageId: z.string().min(1).nullable(),
	scheduledAt: z.string().datetime(),
})

export default async function scheduledText(input: unknown) {
	const params = inputSchema.parse(input)
	await loadKodyConfig()
	return runScheduledText(params, new Date(), {
		scheduleNext: (next) => workflows.create(next),
	})
}

export async function syncScheduledTexts({
	packageId,
}: { packageId?: string } = {}) {
	await loadKodyConfig()
	const result = await enqueueScheduledTexts((input) =>
		workflows.create(packageId ? { ...input, packageId } : input),
	)
	if (result.failed) {
		throw new Error('Some GratiText workflows could not be enqueued')
	}
	return result
}
