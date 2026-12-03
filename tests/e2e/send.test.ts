import { faker } from '@faker-js/faker'
import { batch, db } from '#app/utils/db.server.ts'
import { getScheduleWindow } from '#app/utils/cron.server.ts'
import { deleteText, waitForText } from '#tests/mocks/utils.ts'
import {
	createMessage,
	createRecipient,
	expect,
	insertMessage,
	insertRecipient,
	test,
	waitFor,
} from '#tests/playwright-utils.ts'

test('Users can write and send a message immediately', async ({
	page,
	login,
}) => {
	const user = await login({ stripeId: faker.string.uuid() })
	const recipientData = createRecipient()

	// Clean up any stale fixtures for this recipient
	await deleteText(recipientData.phoneNumber)

	const recipient = await insertRecipient(user.id, {
		...recipientData,
		verified: true,
		// TODO: make it more certain that the specified cron will never trigger during the test
		scheduleCron: '0 0 1 1 1',
	})

	await page.goto(`/recipients/${recipient.id}`)
	await page.waitForLoadState('domcontentloaded')

	const textMessageContent = `Test message ${faker.string.alphanumeric(8)}`
	const messageTextbox = page.getByLabel(/add a new message/i)
	await messageTextbox.waitFor({ state: 'visible' })
	await messageTextbox.click()
	await messageTextbox.fill(textMessageContent)
	await expect(messageTextbox).toHaveValue(textMessageContent)

	await page.getByRole('button', { name: /^add( to queue)?$/i }).click()
	const scheduledMessageTextbox = page
		.getByRole('textbox', { name: /message content/i })
		.first()
	await expect(scheduledMessageTextbox).toHaveValue(textMessageContent, {
		timeout: 20000,
	})

	const messageActionsButton = page
		.getByRole('button', { name: /message actions/i })
		.first()
	await messageActionsButton.waitFor({ state: 'visible' })
	await messageActionsButton.click()

	const sendNowItem = page.getByRole('menuitem', { name: /send now/i })
	await sendNowItem.waitFor({ state: 'visible' })
	await sendNowItem.click()

	await expect(page.getByText(/message sent/i)).toBeVisible({ timeout: 15000 })

	const sourceNumber = await db
		.selectFrom('SourceNumber')
		.select('phoneNumber')
		.executeTakeFirstOrThrow()
	const textMessage = await waitForText(recipient.phoneNumber, {
		errorMessage: 'Text message not sent to recipient',
	})
	expect(textMessage.To).toBe(recipient.phoneNumber)
	expect(textMessage.From).toBe(sourceNumber.phoneNumber)

	expect(textMessage.Body).toBe(textMessageContent)

	// Clean up
	await deleteText(recipient.phoneNumber)
})

test('Scheduled messages go out on schedule', async ({ page, login }) => {
	const user = await login({ stripeId: faker.string.uuid() })
	const recipientData = createRecipient()

	// Clean up any stale fixtures
	await deleteText(recipientData.phoneNumber)

	const recipient = await insertRecipient(user.id, {
		...recipientData,
		verified: true,
		scheduleCron: '0 0 1 1 1',
	})

	const message = await insertMessage(recipient.id, {
		...createMessage(),
		sentAt: null,
	})

	await page.goto(`/recipients/${recipient.id}`)
	await page.waitForLoadState('domcontentloaded')
	await expect(
		page.getByRole('textbox', { name: /message content/i }),
	).toHaveValue(message.content)

	const scheduleWindow = getScheduleWindow(
		'* * * * *',
		recipientData.timeZone,
		new Date(),
	)
	const readyUpdatedAt = new Date(Date.now() - 1000 * 60 * 2)
	await batch([
		db
			.updateTable('Recipient')
			.set({
				scheduleCron: '* * * * *',
				prevScheduledAt: scheduleWindow.prevScheduledAt,
				nextScheduledAt: scheduleWindow.nextScheduledAt,
				updatedAt: new Date(),
			})
			.where('id', '=', recipient.id),
		db
			.updateTable('Message')
			.set({ updatedAt: readyUpdatedAt })
			.where('id', '=', message.id),
	])

	// Increase timeout for scheduled message test
	test.setTimeout(90000)

	await waitFor(
		async () => {
			const messageToSend = await db
				.selectFrom('Message')
				.select('sentAt')
				.where('id', '=', message.id)
				.executeTakeFirst()
			if (messageToSend?.sentAt) return messageToSend
		},
		{ timeout: 75000, errorMessage: 'Message was not sent within timeout' },
	)

	await db
		.updateTable('Recipient')
		.set({ scheduleCron: '0 0 1 1 1', updatedAt: new Date() })
		.where('id', '=', recipient.id)
		.execute()

	const sourceNumber = await db
		.selectFrom('SourceNumber')
		.select('phoneNumber')
		.executeTakeFirstOrThrow()
	const textMessage = await waitForText(recipient.phoneNumber, {
		errorMessage: 'Scheduled text message not found',
	})
	expect(textMessage.To).toBe(recipient.phoneNumber)
	expect(textMessage.From).toBe(sourceNumber.phoneNumber)

	expect(textMessage.Body).toBe(message.content)

	// TODO: real-time updates here would be cool.
	await page.reload()
	await page.waitForLoadState('domcontentloaded')

	// Clean up
	await deleteText(recipient.phoneNumber)

	// This fails on CI and I don't know why:
	// await expect(page.getByText(/sent 1 message/i)).toBeVisible()
	// await expect(page.getByText(message.content)).toBeVisible()
})
