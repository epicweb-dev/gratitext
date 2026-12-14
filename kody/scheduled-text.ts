import { z } from 'zod'
import { runScheduledText } from '../app/utils/scheduled-texts.server.ts'
import { loadKodyConfig } from './env.ts'

const inputSchema = z.object({
	recipientId: z.string().min(1),
	messageId: z.string().min(1).nullable(),
	scheduledAt: z.string().datetime(),
})

export default async function scheduledText(input: unknown) {
	const params = inputSchema.parse(input)
	await loadKodyConfig()
	return runScheduledText(params)
}
