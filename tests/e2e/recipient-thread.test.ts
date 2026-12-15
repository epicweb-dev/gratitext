import { faker } from '@faker-js/faker'
import { createId } from '@paralleldrive/cuid2'
import { db } from '#app/utils/db.server.ts'
import {
	expect,
	insertMessage,
	insertRecipient,
	test,
} from '#tests/playwright-utils.ts'

async function createVerifiedRecipient(userId: string) {
	return insertRecipient(userId, {
		verified: true,
		scheduleCron: '0 0 1 1 1',
	})
}

test('shows a single pending draft and reopens a warmed thread without fetching its data', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipient = await createVerifiedRecipient(user.id)
	await page.goto('/recipients')
	const link = page.getByRole('link', { name: recipient.name })
	await link.hover()
	await link.click()
	await expect(
		page.getByRole('textbox', { name: /add a new message/i }),
	).toBeVisible()

	let release!: () => void
	const delay = new Promise<void>((resolve) => {
		release = resolve
	})
	await page.route('**/new.data*', async (route) => {
		if (route.request().method() === 'POST') await delay
		await route.continue()
	})
	const draft = 'A note worth waiting for'
	await page.getByRole('textbox', { name: /add a new message/i }).fill(draft)
	await page.getByRole('button', { name: /add to queue/i }).click()
	try {
		await expect(page.getByText('Adding to queue…')).toBeVisible()
		await expect(page.getByText(draft, { exact: true })).toHaveCount(1)
	} finally {
		release()
	}
	await expect(page.getByText('Adding to queue…')).toHaveCount(0)
	await expect(
		page.getByRole('textbox', { name: /message content/i }),
	).toHaveValue(draft)
	const requests: string[] = []
	page.on('request', (request) => {
		const url = new URL(request.url())
		if (
			url.pathname.endsWith('.data') ||
			(url.pathname === '/resources/recipient-data' &&
				url.searchParams.get('resource') !== 'history')
		) {
			requests.push(url.pathname)
		}
	})
	await page
		.getByRole('link', { name: /all recipients/i })
		.last()
		.click()
	await expect(link).toBeVisible()
	await link.click()
	await expect(
		page.getByRole('textbox', { name: /message content/i }),
	).toHaveValue(draft)
	expect(requests).toEqual([])
})

test('message mutations reject a queued message owned by another account', async ({
	page,
	login,
	insertNewUser,
}) => {
	const owner = await insertNewUser()
	const otherRecipient = await createVerifiedRecipient(owner.id)
	const draft = await insertMessage(otherRecipient.id, {
		content: 'Private queued note',
		sentAt: null,
	})
	const user = await login({ stripeId: faker.string.uuid() })
	const ownRecipient = await createVerifiedRecipient(user.id)
	const attempts: Array<Record<string, string>> = [
		{ intent: 'update-content-message', content: 'Changed' },
		{ intent: 'update-order-message', order: '123' },
		{ intent: 'delete-message' },
	]
	for (const form of attempts) {
		for (const recipient of [ownRecipient, otherRecipient]) {
			const response = await page.request.post(
				`/recipients/${recipient.id}.data?index`,
				{ form: { ...form, id: draft.id } },
			)
			expect(response.status()).toBe(404)
		}
	}
	const add = await page.request.post(
		`/recipients/${otherRecipient.id}/new.data`,
		{
			form: { content: 'Unauthorized note', inline: 'yes' },
		},
	)
	expect(add.status()).toBe(404)
	const send = await page.request.post(
		`/recipients/${ownRecipient.id}.data?index`,
		{
			form: { intent: 'send-message', id: draft.id },
		},
	)
	expect(await send.text()).toContain('Message not found')
	const messages = await db
		.selectFrom('Message')
		.select(['id', 'content', 'order', 'sentAt'])
		.where('recipientId', '=', otherRecipient.id)
		.execute()
	expect(messages).toEqual([
		{ id: draft.id, content: draft.content, order: draft.order, sentAt: null },
	])
})

test('a scheduled message is editable by its owner and sent history is immutable', async ({
	page,
	login,
}) => {
	const user = await login()
	const recipient = await createVerifiedRecipient(user.id)
	await insertMessage(recipient.id, {
		content: 'History stays unchanged',
		sentAt: new Date('2025-01-01'),
	})
	const draft = await insertMessage(recipient.id, {
		content: 'Original queued note',
		sentAt: null,
	})
	await page.goto(`/recipients/${recipient.id}`)
	await page.waitForLoadState('networkidle')
	const message = page.getByRole('textbox', { name: 'Message content' })
	await expect(message).toHaveValue(draft.content)
	await expect(page.getByText('History stays unchanged')).toBeVisible()
	await message.fill('Updated queued note')
	await page.getByRole('button', { name: 'Save' }).click()
	await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0)
	await page.reload()
	await expect(message).toHaveValue('Updated queued note')
	await expect(page.getByText('History stays unchanged')).toBeVisible()
})

test('Enter adds a newline to a new message instead of queueing it', async ({
	page,
	login,
}) => {
	const user = await login({ stripeId: faker.string.uuid() })
	const recipient = await createVerifiedRecipient(user.id)

	await page.goto(`/recipients/${recipient.id}`)
	await page.waitForLoadState('networkidle')
	const input = page.getByRole('textbox', { name: /add a new message/i })
	await input.click()
	await input.pressSequentially('First line')
	await input.press('Enter')
	await input.pressSequentially('Second line')
	await expect(input).toHaveValue('First line\nSecond line')
	const getQueuedContent = async () => {
		const messages = await db
			.selectFrom('Message')
			.select('content')
			.where('recipientId', '=', recipient.id)
			.execute()
		return messages.map((m) => m.content).sort()
	}
	expect(await getQueuedContent()).toEqual([])

	await page.getByRole('button', { name: /add to queue/i }).click()
	await expect(input).toHaveValue('')
	await expect.poll(getQueuedContent).toEqual(['First line\nSecond line'])

	await input.pressSequentially('Shortcut')
	await input.press('ControlOrMeta+Enter')
	await expect(input).toHaveValue('')
	await expect
		.poll(getQueuedContent)
		.toEqual(['First line\nSecond line', 'Shortcut'])
})

test('Scrolling to the top of the thread loads earlier messages', async ({
	page,
	login,
}) => {
	const user = await login({ stripeId: faker.string.uuid() })
	const recipient = await createVerifiedRecipient(user.id)
	const messageCount = 75
	const firstSentAt = new Date('2025-01-01T12:00:00Z').getTime()
	const now = new Date()
	await db
		.insertInto('Message')
		.values(
			Array.from({ length: messageCount }, (_, i) => ({
				id: createId(),
				createdAt: now,
				updatedAt: now,
				twilioId: null,
				recipientId: recipient.id,
				content: `Past message ${i + 1}`,
				sentAt: new Date(firstSentAt + i * 1000 * 60 * 60 * 24),
				order: i,
			})),
		)
		.execute()

	await page.goto(`/recipients/${recipient.id}`)
	await page.waitForLoadState('networkidle')
	const thread = page.getByRole('region', { name: 'Messages' })
	const messages = thread.getByText(/^Past message \d+$/)
	await expect(
		thread.getByText('Past message 75', { exact: true }),
	).toBeVisible()
	await expect(messages).toHaveCount(30)

	const scrollToTop = async () => {
		await messages.last().hover()
		await page.mouse.wheel(0, -100_000)
	}

	await scrollToTop()
	await expect(messages).toHaveCount(60)
	await scrollToTop()
	await expect(messages).toHaveCount(messageCount)
	await expect(
		thread.getByText('Past message 1', { exact: true }),
	).toBeAttached()
	await expect(
		thread.getByText(/scroll up to load earlier messages/i),
	).toHaveCount(0)
})
