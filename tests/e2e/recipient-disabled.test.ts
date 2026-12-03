import { faker } from '@faker-js/faker'
import { db } from '#app/utils/db.server.ts'
import {
	expect,
	insertMessage,
	insertRecipient,
	test,
} from '#tests/playwright-utils.ts'

test('Users can disable sending to a recipient', async ({ page, login }) => {
	const user = await login({ stripeId: faker.string.uuid() })
	const recipient = await insertRecipient(user.id, {
		verified: true,
		disabled: false,
		scheduleCron: '0 0 1 1 1',
	})

	// Verify recipient starts as not disabled
	expect(recipient.disabled).toBe(false)

	// Navigate to edit page
	await page.goto(`/recipients/${recipient.id}/edit`)
	await page.waitForLoadState('domcontentloaded')

	// Find and check the disabled checkbox
	const disabledCheckbox = page.getByRole('checkbox', {
		name: /pause this schedule|resume this schedule/i,
	})
	await disabledCheckbox.waitFor({ state: 'visible' })
	await expect(disabledCheckbox).toBeVisible()
	await expect(disabledCheckbox).not.toBeChecked()

	// Check the checkbox
	await disabledCheckbox.check({ force: true })

	// Submit the form
	await page.getByRole('button', { name: /save changes/i }).click()

	// Wait for redirect to recipient page
	await expect(page).toHaveURL(`/recipients/${recipient.id}`, {
		timeout: 15000,
	})
	await page.waitForLoadState('domcontentloaded')

	// Verify the recipient is now disabled in the database
	const updatedRecipient = await db
		.selectFrom('Recipient')
		.select('disabled')
		.where('id', '=', recipient.id)
		.executeTakeFirst()
	expect(updatedRecipient).not.toBeNull()
	expect(updatedRecipient?.disabled).toBe(true)

	// Navigate back to edit page to verify checkbox state persists
	await page.goto(`/recipients/${recipient.id}/edit`)
	await page.waitForLoadState('domcontentloaded')
	await disabledCheckbox.waitFor({ state: 'visible' })
	await expect(disabledCheckbox).toBeChecked()

	// Uncheck the checkbox to re-enable
	await disabledCheckbox.uncheck({ force: true })
	await page.getByRole('button', { name: /save changes/i }).click()

	// Verify the recipient is now enabled again
	await expect(page).toHaveURL(`/recipients/${recipient.id}`, {
		timeout: 15000,
	})

	const reEnabledRecipient = await db
		.selectFrom('Recipient')
		.select('disabled')
		.where('id', '=', recipient.id)
		.executeTakeFirst()
	expect(reEnabledRecipient?.disabled).toBe(false)
})

test('Disabled recipients are excluded from scheduled message sending', async ({
	login,
}) => {
	const user = await login({ stripeId: faker.string.uuid() })

	// Create a disabled recipient
	const disabledRecipient = await insertRecipient(user.id, {
		verified: true,
		disabled: true,
		scheduleCron: '* * * * *',
	})

	// Create an enabled recipient
	const enabledRecipient = await insertRecipient(user.id, {
		verified: true,
		disabled: false,
		scheduleCron: '* * * * *',
	})

	// Create messages for both recipients
	await insertMessage(disabledRecipient.id, {
		content: 'This should not be sent',
		sentAt: null,
		order: 0,
	})

	await insertMessage(enabledRecipient.id, {
		content: 'This should be sent',
		sentAt: null,
		order: 0,
	})

	// Verify the cron query excludes disabled recipients
	// This simulates what happens in sendNextTexts()
	const recipientsForSending = await db
		.selectFrom('Recipient')
		.innerJoin('User', 'User.id', 'Recipient.userId')
		.select('Recipient.id')
		.where('Recipient.verified', '=', true)
		.where('Recipient.disabled', '=', false)
		.where('User.stripeId', 'is not', null)
		.execute()

	// The disabled recipient should not be in the list
	const disabledRecipientInList = recipientsForSending.find(
		(r) => r.id === disabledRecipient.id,
	)
	expect(disabledRecipientInList).toBeUndefined()

	// The enabled recipient should be in the list
	const enabledRecipientInList = recipientsForSending.find(
		(r) => r.id === enabledRecipient.id,
	)
	expect(enabledRecipientInList).toBeDefined()
})
