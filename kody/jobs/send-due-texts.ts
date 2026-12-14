import { workflows } from 'kody:runtime'
import { enqueueScheduledTexts } from '../../app/utils/scheduled-texts.server.ts'
import { loadKodyConfig } from '../env.ts'

export default async function sendDueTexts() {
	await loadKodyConfig()
	const result = await enqueueScheduledTexts((input) => workflows.create(input))
	if (result.failed)
		throw new Error('Some GratiText workflows could not be enqueued')
	return result
}
