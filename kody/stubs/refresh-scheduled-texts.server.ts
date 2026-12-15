import { workflows } from 'kody:runtime'
import { enqueueScheduledTexts } from '../../app/utils/scheduled-texts.server.ts'

export async function refreshScheduledTexts(recipientId: string) {
	try {
		await enqueueScheduledTexts((input) => workflows.create(input), {
			recipientId,
		})
	} catch {
		console.error('Could not refresh GratiText scheduled texts', {
			recipientId,
		})
	}
}

export async function refreshScheduledTextsForUser(userId: string) {
	try {
		await enqueueScheduledTexts((input) => workflows.create(input), {
			userId,
		})
	} catch {
		console.error('Could not refresh GratiText scheduled texts for user', {
			userId,
		})
	}
}
