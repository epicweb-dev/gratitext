import { getFormProps, useForm, getTextareaProps } from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import { invariantResponse } from '@epic-web/invariant'
import {
	type ActionFunctionArgs,
	data as json,
	type LoaderFunctionArgs,
	type MetaFunction,
	Form,
	useActionData,
} from 'react-router'
import { createId } from '@paralleldrive/cuid2'
import { sql } from 'kysely'
import { z } from 'zod'
import { ErrorList, TextareaField } from '#app/components/forms.js'
import { ButtonLink } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { StatusButton } from '#app/components/ui/status-button.js'
import { requireUserId } from '#app/utils/auth.server.js'
import { db } from '#app/utils/db.server.js'
import { useIsPending } from '#app/utils/misc.js'
import { refreshScheduledTexts } from '#app/utils/refresh-scheduled-texts.server.ts'
import { redirectWithToast } from '#app/utils/toast.server.js'

export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const { recipientId } = params
	invariantResponse(recipientId, 'Invalid recipient', { status: 400 })
	const recipient = await db
		.selectFrom('Recipient')
		.select(['name', 'phoneNumber'])
		.where('id', '=', recipientId)
		.where('userId', '=', userId)
		.executeTakeFirst()
	invariantResponse(recipient, 'Recipient not found', { status: 404 })
	return json({ recipient })
}

const NewMessageSchema = z.object({
	content: z.string().min(1).max(5000),
})
export async function action({ request, params }: ActionFunctionArgs) {
	const userId = await requireUserId(request)
	const { recipientId } = params
	invariantResponse(recipientId, 'Invalid recipient', { status: 400 })
	const formData = await request.formData()
	const submission = parseWithZod(formData, {
		schema: NewMessageSchema,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	const data = submission.value
	const now = new Date()
	const id = createId()
	const inserted = await db
		.insertInto('Message')
		.columns([
			'id',
			'content',
			'recipientId',
			'order',
			'createdAt',
			'updatedAt',
		])
		.expression(
			db
				.selectFrom('Recipient')
				.where('id', '=', recipientId)
				.where('userId', '=', userId)
				.select([
					sql<string>`${id}`.as('messageId'),
					sql<string>`${data.content}`.as('content'),
					'Recipient.id',
					sql<number>`coalesce((select min("order") / 2 from Message where recipientId = Recipient.id and sentAt is null), 10000)`.as(
						'queueOrder',
					),
					sql<Date>`${now}`.as('createdAt'),
					sql<Date>`${now}`.as('updatedAt'),
				]),
		)
		.returning('id')
		.executeTakeFirst()
	if (!inserted)
		return json(
			{ result: submission.reply({ formErrors: ['Recipient not found'] }) },
			{ status: 404 },
		)

	await refreshScheduledTexts(recipientId)
	if (formData.get('inline') === 'yes')
		return json({ result: submission.reply() })
	return redirectWithToast(`/recipients/${recipientId}`, {
		type: 'success',
		title: 'Message created',
		description: 'Your message has been created',
	})
}

export const meta: MetaFunction<typeof loader> = ({ data }) => {
	return [
		{
			title: `New Message | ${data?.recipient?.name ?? data?.recipient?.phoneNumber} | GratiText`,
		},
	]
}

export default function RecipientIdNew() {
	const actionData = useActionData<typeof action>()
	const isPending = useIsPending()
	const [updateContentForm, updateContentFields] = useForm({
		id: `new-message-form`,
		constraint: getZodConstraint(NewMessageSchema),
		lastResult: actionData?.result,
		onValidate({ formData }) {
			return parseWithZod(formData, { schema: NewMessageSchema })
		},
		shouldRevalidate: 'onBlur',
	})

	return (
		<div className="flex flex-col gap-6">
			<div>
				<h2 className="text-foreground text-2xl font-bold">New message</h2>
				<p className="text-muted-foreground mt-1 text-sm">
					Write it in your own words. It will be sent at the next scheduled
					time.
				</p>
			</div>
			<Form
				className="flex w-full flex-col gap-4"
				method="POST"
				{...getFormProps(updateContentForm)}
			>
				<TextareaField
					className="w-full"
					labelProps={{ children: `Message` }}
					textareaProps={{
						...getTextareaProps(updateContentFields.content),
						autoFocus: true,
						placeholder: 'Thank you for always…',
						rows: 5,
					}}
					errors={updateContentFields.content.errors}
				/>
				<ErrorList
					id={updateContentForm.errorId}
					errors={updateContentForm.errors}
				/>
				<div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
					<ButtonLink variant="secondary" to="..">
						Cancel
					</ButtonLink>
					<StatusButton
						status={isPending ? 'pending' : 'idle'}
						type="submit"
						variant="brand"
					>
						<Icon name="check">Save message</Icon>
					</StatusButton>
				</div>
			</Form>
		</div>
	)
}
