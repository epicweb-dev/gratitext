import { getFormProps, getTextareaProps, useForm } from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import { invariantResponse } from '@epic-web/invariant'
import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import {
	data as json,
	type ActionFunctionArgs,
	type ClientLoaderFunctionArgs,
	type LoaderFunctionArgs,
	Link,
	useFetcher,
	useLoaderData,
	useSearchParams,
} from 'react-router'
import { z } from 'zod'
import {
	ErrorMessage,
	GeneralErrorBoundary,
} from '#app/components/error-boundary.tsx'
import { ErrorList } from '#app/components/forms.js'
import { Button } from '#app/components/ui/button.tsx'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '#app/components/ui/dropdown-menu.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { StatusButton } from '#app/components/ui/status-button.js'
import { requireUserId } from '#app/utils/auth.server.ts'
import { getHints } from '#app/utils/client-hints.js'
import {
	fetchRecipientResource,
	prefetchRecipient,
	readRecipientCache,
	revalidateRecipientCache,
	useSeedRecipientCache,
} from '#app/utils/recipient-cache.ts'
import { CronParseError, getSendTime } from '#app/utils/cron.server.js'
import { db } from '#app/utils/db.server.ts'
import { formatThreadDate, formatThreadTime } from '#app/utils/format-date.ts'
import { cn } from '#app/utils/misc.tsx'
import { refreshScheduledTexts } from '#app/utils/refresh-scheduled-texts.server.ts'
import { getSubscriptionTier } from '#app/utils/stripe.server.ts'
import { sendTextToRecipient } from '#app/utils/text.server.js'
import { createToastHeaders } from '#app/utils/toast.server.js'
import { getHistory, type loadHistory } from './__history.server.ts'

type LoaderData = Awaited<ReturnType<typeof loader>>['data']
type FutureMessage = LoaderData['futureMessages'][number]

/** Mirrors the per-day send allowance enforced in `sendTextToRecipient`. */
const DAILY_SEND_LIMIT = { none: 0, basic: 1, premium: 10 } as const

export async function loader({ params, request }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const hints = getHints(request)
	const url = new URL(request.url)
	const searchQuery = url.searchParams.get('search') ?? ''
	const startDateFilter = url.searchParams.get('startDate') ?? ''
	const endDateFilter = url.searchParams.get('endDate') ?? ''
	const recipient = await db
		.selectFrom('Recipient')
		.leftJoin('OptOut', 'OptOut.phoneNumber', 'Recipient.phoneNumber')
		.innerJoin('User', 'User.id', 'Recipient.userId')
		.select([
			'Recipient.id',
			'Recipient.scheduleCron',
			'Recipient.timeZone',
			'Recipient.phoneNumber',
			'OptOut.id as optOut',
			'User.stripeId',
		])
		.where('Recipient.id', '=', params.recipientId ?? '')
		.where('Recipient.userId', '=', userId)
		.executeTakeFirst()

	if (!recipient) {
		throw new Response('Not found', { status: 404 })
	}

	const { optOut, stripeId, ...recipientProps } = recipient
	const displayTimeZone = hints.timeZone || recipient.timeZone
	const [history, messages, sendNow] = await Promise.all([
		getHistory(recipient.id, displayTimeZone, url.searchParams),
		getFutureMessages(recipient.id),
		getSendPolicy(userId, stripeId),
	])
	return json({
		...history,
		optedOut: Boolean(optOut),
		recipient: recipientProps,
		sendNow,
		searchQuery,
		startDateFilter,
		endDateFilter,
		cronError: (() => {
			try {
				getSendTime(recipient.scheduleCron, { tz: recipient.timeZone }, 0)
				return null
			} catch (error) {
				return error instanceof CronParseError ? error.message : 'Invalid cron'
			}
		})(),
		futureMessages: formatFutureMessages(
			messages,
			recipientProps,
			Boolean(optOut),
			displayTimeZone,
		),
	})
}

async function getSendPolicy(userId: string, stripeId: string | null) {
	const subscriptionTier = await getSubscriptionTier(stripeId)
	const dailyLimit = DAILY_SEND_LIMIT[subscriptionTier]
	const sentInLastDay = dailyLimit
		? Number(
				(
					await db
						.selectFrom('Message')
						.innerJoin('Recipient', 'Recipient.id', 'Message.recipientId')
						.select((eb) => eb.fn.countAll<number>().as('count'))
						.where('Recipient.userId', '=', userId)
						.where(
							'Message.sentAt',
							'>=',
							new Date(Date.now() - 1000 * 60 * 60 * 23),
						)
						.executeTakeFirstOrThrow()
				).count,
			)
		: 0
	return subscriptionTier === 'none'
		? { disabled: true, reason: 'Subscribe to send messages' }
		: sentInLastDay >= dailyLimit
			? { disabled: true, reason: "Today's limit reached" }
			: { disabled: false, reason: null }
}

function formatFutureMessages(
	messages: Awaited<ReturnType<typeof getFutureMessages>>,
	recipient: { scheduleCron: string; timeZone: string },
	optOut: boolean,
	displayTimeZone: string,
) {
	return messages
		.sort((m1, m2) => m1.order - m2.order)
		.map((m, i, arr) => {
			const base = {
				id: m.id,
				content: m.content,
				order: m.order,
				earlierOrder: null,
				laterOrder: null,
				sendAtDisplay: null as string | null,
				sendAtTime: null as string | null,
			}
			if (optOut) return base

			try {
				const lastItem = arr[arr.length - 1]
				const oneBefore = arr[i - 1]?.order ?? 0
				const twoBefore = arr[i - 2]?.order ?? 0
				const oneAfter = arr[i + 1]?.order ?? (lastItem?.order ?? 0) + 1
				const twoAfter = arr[i + 2]?.order ?? (lastItem?.order ?? 0) + 1
				const isFirst = i === 0
				const isLast = i === arr.length - 1
				const earlierOrder = isFirst ? null : (oneBefore + twoBefore) / 2
				const laterOrder = isLast ? null : (oneAfter + twoAfter) / 2
				const sendAt = getSendTime(
					recipient.scheduleCron,
					{ tz: recipient.timeZone },
					i,
				)
				return {
					...base,
					earlierOrder,
					laterOrder,
					sendAtDisplay: formatThreadDate(sendAt, displayTimeZone),
					sendAtTime: formatThreadTime(sendAt, displayTimeZone),
				}
			} catch (error) {
				return {
					...base,
					sendAtDisplay:
						error instanceof CronParseError
							? `Invalid cron: ${error.cronString}`
							: 'Invalid schedule',
				}
			}
		})
}

export function clientLoader({
	serverLoader,
	params,
	request,
}: ClientLoaderFunctionArgs) {
	return readRecipientCache(
		'thread',
		params.recipientId,
		new URL(request.url).search,
		() => serverLoader<typeof loader>(),
	)
}

export const shouldRevalidate = revalidateRecipientCache

async function getFutureMessages(recipientId: string) {
	const messages: Array<{
		id: string
		content: string
		sentAt: Date | null
		order: number
	}> = []
	for (let offset = 0; ; offset += 500) {
		const page = await db
			.selectFrom('Message')
			.select(['id', 'content', 'sentAt', 'order'])
			.where('recipientId', '=', recipientId)
			.where('sentAt', 'is', null)
			.orderBy('order')
			.limit(500)
			.offset(offset)
			.execute()
		messages.push(...page)
		if (page.length < 500) return messages
	}
}

type MessageActionArgs = {
	request: Request
	userId: string
	recipientId: string
	formData: FormData
}

const sendMessageActionIntent = 'send-message'
const deleteMessageActionIntent = 'delete-message'
const updateMessageOrderActionIntent = 'update-order-message'
const updateMessageContentActionIntent = 'update-content-message'

export async function action({ request, params }: ActionFunctionArgs) {
	const userId = await requireUserId(request)
	const recipientId = params.recipientId
	invariantResponse(recipientId, 'Invalid recipient', { status: 400 })
	const formData = await request.formData()
	const intent = formData.get('intent')
	switch (intent) {
		case sendMessageActionIntent: {
			return sendMessageAction({ request, userId, recipientId, formData })
		}
		case deleteMessageActionIntent: {
			return deleteMessageAction({ request, userId, recipientId, formData })
		}
		case updateMessageContentActionIntent: {
			return updateMessageContentAction({
				request,
				userId,
				recipientId,
				formData,
			})
		}
		case updateMessageOrderActionIntent: {
			return updateMessageOrderAction({
				request,
				userId,
				recipientId,
				formData,
			})
		}
		default: {
			throw new Response(`Invalid intent "${intent}"`, { status: 400 })
		}
	}
}

const SendMessageSchema = z.object({ id: z.string() })
async function sendMessageAction({
	formData,
	userId,
	recipientId,
}: MessageActionArgs) {
	const submission = parseWithZod(formData, {
		schema: SendMessageSchema,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}
	const { stripeId } = await db
		.selectFrom('User')
		.select('stripeId')
		.where('id', '=', userId)
		.executeTakeFirstOrThrow()
	if (!stripeId) {
		return json(
			{
				result: submission.reply({
					formErrors: ['Please subscribe in settings'],
				}),
			},
			{ status: 400 },
		)
	}

	const data = submission.value

	const message = await db
		.selectFrom('Message')
		.innerJoin('Recipient', 'Recipient.id', 'Message.recipientId')
		.select(['Message.id', 'Recipient.id as recipientId'])
		.where('Message.id', '=', data.id)
		.where('Message.recipientId', '=', recipientId)
		.where('Recipient.userId', '=', userId)
		.executeTakeFirst()
	if (!message) {
		return json({
			result: submission.reply({ formErrors: ['Message not found'] }),
		})
	}

	const response = await sendTextToRecipient({
		messageId: message.id,
		recipientId: message.recipientId,
	})
	if (response.status === 'error') {
		return json({
			result: submission.reply({ formErrors: [response.error] }),
		})
	}

	return json(
		{ result: submission.reply() },
		{
			status: 200,
			headers: await createToastHeaders({
				type: 'success',
				title: 'Message sent',
				description: 'Your message has been sent',
			}),
		},
	)
}

const DeleteMessageSchema = z.object({ id: z.string() })
async function deleteMessageAction({
	formData,
	recipientId,
	userId,
}: MessageActionArgs) {
	const submission = parseWithZod(formData, {
		schema: DeleteMessageSchema,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	const data = submission.value
	const deleted = await db
		.deleteFrom('Message')
		.where('id', '=', data.id)
		.where('recipientId', '=', recipientId)
		.where('sentAt', 'is', null)
		.where(
			'recipientId',
			'in',
			db.selectFrom('Recipient').select('id').where('userId', '=', userId),
		)
		.returning('id')
		.executeTakeFirst()
	if (!deleted)
		return json(
			{
				result: submission.reply({ formErrors: ['Queued message not found'] }),
			},
			{ status: 404 },
		)
	await refreshScheduledTexts(recipientId)
	return json({ result: submission.reply() }, { status: 200 })
}

const UpdateMessageContentSchema = z.object({
	id: z.string(),
	content: z.string().min(1).max(5000),
})
async function updateMessageContentAction({
	formData,
	recipientId,
	userId,
}: MessageActionArgs) {
	const submission = parseWithZod(formData, {
		schema: UpdateMessageContentSchema,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	const data = submission.value
	const updated = await db
		.updateTable('Message')
		.set({ content: data.content, updatedAt: new Date() })
		.where('id', '=', data.id)
		.where('recipientId', '=', recipientId)
		.where('sentAt', 'is', null)
		.where(
			'recipientId',
			'in',
			db.selectFrom('Recipient').select('id').where('userId', '=', userId),
		)
		.returning('id')
		.executeTakeFirst()
	if (!updated)
		return json(
			{
				result: submission.reply({ formErrors: ['Queued message not found'] }),
			},
			{ status: 404 },
		)
	return json({ result: submission.reply() }, { status: 200 })
}

const UpdateMessageOrderSchema = z.object({
	id: z.string(),
	order: z.number().min(0),
})
async function updateMessageOrderAction({
	formData,
	recipientId,
	userId,
}: MessageActionArgs) {
	const submission = parseWithZod(formData, {
		schema: UpdateMessageOrderSchema,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	const data = submission.value
	const updated = await db
		.updateTable('Message')
		.set({ order: data.order, updatedAt: new Date() })
		.where('id', '=', data.id)
		.where('recipientId', '=', recipientId)
		.where('sentAt', 'is', null)
		.where(
			'recipientId',
			'in',
			db.selectFrom('Recipient').select('id').where('userId', '=', userId),
		)
		.returning('id')
		.executeTakeFirst()
	if (!updated)
		return json(
			{
				result: submission.reply({ formErrors: ['Queued message not found'] }),
			},
			{ status: 404 },
		)
	await refreshScheduledTexts(recipientId)
	return json({ result: submission.reply() }, { status: 200 })
}

const bubbleClassName =
	'flex w-full flex-col gap-3 rounded-[1.25rem] px-5 py-4 text-base leading-relaxed md:max-w-[35rem] md:px-6 md:py-5'

/**
 * Sizes a textarea to its content without JS: an invisible replica of the
 * text sits in the same grid cell so the cell (and the textarea) grows with
 * it. Give the wrapper and the textarea the same font and padding classes.
 */
function GrowWrap({
	value,
	className,
	children,
}: {
	value: string
	className?: string
	children: ReactNode
}) {
	return (
		<div
			data-value={value}
			className={cn(
				"grid min-w-0 *:[grid-area:1/1/2/2] after:invisible after:whitespace-pre-wrap after:content-[attr(data-value)_'_'] after:[grid-area:1/1/2/2]",
				className,
			)}
		>
			{children}
		</div>
	)
}

export default function RecipientRoute() {
	const data = useLoaderData<typeof loader>()
	const newMessageFetcher = useFetcher<typeof action>()
	const isCreating = newMessageFetcher.state !== 'idle'
	const newMessageInputRef = useRef<HTMLTextAreaElement | null>(null)
	const shouldClearMessageInput = useRef(false)
	const [draft, setDraft] = useState('')
	const [searchParams] = useSearchParams()
	const search = searchParams.toString()
	useSeedRecipientCache('thread', data.recipient.id, search, data)
	const threadKey = JSON.stringify([
		data.recipient.id,
		data.searchQuery,
		data.startDateFilter,
		data.endDateFilter,
	])
	const currentThreadRef = useRef(threadKey)
	const pendingHistoryRef = useRef<object | null>(null)
	const [isLoadingMore, setLoadingMore] = useState(false)
	const [historyError, setHistoryError] = useState(false)
	const pendingContent =
		newMessageFetcher.state === 'submitting'
			? newMessageFetcher.formData?.get('content')
			: null
	const [pastMessages, setPastMessages] = useState(data.pastMessages)
	const [pastNextCursor, setPastNextCursor] = useState(data.nextCursor)
	const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
		null,
	)
	const pendingScrollRef = useRef<{ height: number; top: number } | null>(null)
	const shouldScrollToBottomRef = useRef(true)
	const pastMessagesForDisplay = useMemo(
		() => [...pastMessages].reverse(),
		[pastMessages],
	)

	useEffect(() => {
		if (newMessageFetcher.state !== 'idle') {
			shouldClearMessageInput.current = true
			return
		}
		if (!shouldClearMessageInput.current) return

		const hasErrors = Boolean(newMessageFetcher.data?.result?.error)
		if (
			!hasErrors &&
			newMessageInputRef.current &&
			newMessageFetcher.data?.result
		) {
			newMessageInputRef.current.value = ''
			setDraft('')
		}
		shouldClearMessageInput.current = false
	}, [newMessageFetcher.state, newMessageFetcher.data])

	useLayoutEffect(() => {
		if (currentThreadRef.current !== threadKey) {
			currentThreadRef.current = threadKey
			pendingHistoryRef.current = null
			pendingScrollRef.current = null
			shouldScrollToBottomRef.current = true
			setLoadingMore(false)
			setHistoryError(false)
			setPastMessages(data.pastMessages)
			setPastNextCursor(data.nextCursor)
		} else {
			const ids = new Set(data.pastMessages.map((message) => message.id))
			setPastMessages((previous) => [
				...data.pastMessages,
				...previous.filter((message) => !ids.has(message.id)),
			])
		}
	}, [data.pastMessages, data.nextCursor, threadKey])

	useEffect(() => {
		if (!pastNextCursor) return
		const params = new URLSearchParams(search)
		params.set('cursor', pastNextCursor)
		prefetchRecipient('history', data.recipient.id, params.toString())
	}, [data.recipient.id, pastNextCursor, search])

	useLayoutEffect(() => {
		const container = scrollContainer
		if (!container) return
		if (shouldScrollToBottomRef.current) {
			container.scrollTop = container.scrollHeight
			shouldScrollToBottomRef.current = false
			return
		}
		const pending = pendingScrollRef.current
		if (!pending) return
		container.scrollTop =
			pending.top + (container.scrollHeight - pending.height)
		pendingScrollRef.current = null
	}, [pastMessages, scrollContainer])

	const handleScroll = useCallback(
		async (container: HTMLDivElement) => {
			if (container.scrollTop > 120) return
			if (!pastNextCursor) return
			if (shouldScrollToBottomRef.current) return
			if (pendingHistoryRef.current) return

			const params = new URLSearchParams(searchParams)
			params.set('cursor', pastNextCursor)
			const operation = {}
			pendingHistoryRef.current = operation
			setLoadingMore(true)
			setHistoryError(false)
			try {
				const query = params.toString()
				const page = await readRecipientCache(
					'history',
					data.recipient.id,
					query,
					() =>
						fetchRecipientResource<Awaited<ReturnType<typeof loadHistory>>>(
							'history',
							data.recipient.id,
							query,
						),
				)
				if (pendingHistoryRef.current !== operation) return
				pendingScrollRef.current = {
					height: container.scrollHeight,
					top: container.scrollTop,
				}
				setPastMessages((previous) => {
					const ids = new Set(previous.map((message) => message.id))
					return [
						...previous,
						...page.pastMessages.filter((message) => !ids.has(message.id)),
					]
				})
				setPastNextCursor(page.nextCursor)
			} catch {
				if (pendingHistoryRef.current === operation) setHistoryError(true)
			} finally {
				if (pendingHistoryRef.current === operation) {
					pendingHistoryRef.current = null
					setLoadingMore(false)
				}
			}
		},
		[data.recipient.id, pastNextCursor, searchParams],
	)

	useEffect(() => {
		const container = scrollContainer
		if (!container) return
		const onScroll = () => void handleScroll(container)
		container.addEventListener('scroll', onScroll, { passive: true })
		return () => {
			container.removeEventListener('scroll', onScroll)
		}
	}, [handleScroll, scrollContainer])

	const isPastFiltered = Boolean(
		data.searchQuery || data.startDateFilter || data.endDateFilter,
	)
	const hasPastMessages = pastMessagesForDisplay.length > 0
	const hasFutureMessages =
		data.futureMessages.length > 0 || typeof pendingContent === 'string'
	const hasAnyMessages = hasPastMessages || hasFutureMessages
	const hasDraft = draft.trim().length > 0
	const newMessageErrors = newMessageFetcher.data?.result?.error
		? (newMessageFetcher.data.result.error.content ??
			newMessageFetcher.data.result.error[''] ??
			[])
		: null

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div
				ref={setScrollContainer}
				className="relative flex min-h-0 flex-1 flex-col overflow-y-auto pt-5 md:pt-7"
			>
				{data.cronError ? (
					<div className="border-destructive/40 bg-destructive/10 text-foreground-destructive mb-4 rounded-2xl border p-4 text-sm">
						<strong className="font-semibold">Invalid schedule:</strong>{' '}
						{data.cronError}{' '}
						<Link to="edit" className="underline underline-offset-4">
							Update the schedule
						</Link>
					</div>
				) : null}
				{hasAnyMessages ? (
					<>
						{
							<p
								aria-live="polite"
								className="text-subtle-foreground mb-4 min-h-4 text-center text-xs"
							>
								{historyError
									? 'Could not load earlier messages. Scroll to retry.'
									: isLoadingMore
										? 'Loading earlier messages…'
										: pastNextCursor
											? 'Scroll up to load earlier messages'
											: null}
							</p>
						}
						<ul className="flex flex-col gap-3 pb-4 md:items-end md:gap-4">
							{pastMessagesForDisplay.map((m) => (
								<li
									key={m.id}
									className={cn(
										bubbleClassName,
										'bg-sent text-sent-foreground md:w-fit',
									)}
								>
									<p className="flex items-center gap-3 text-sm">
										<Icon
											name="check"
											size="sm"
											className="shrink-0"
											aria-hidden="true"
										/>
										<span>
											Sent on{' '}
											<time dateTime={m.sentAtIso} title={m.sentAtTime}>
												{m.sentAtDisplay}
											</time>
										</span>
									</p>
									<p className="whitespace-pre-wrap">{m.content}</p>
								</li>
							))}
							{typeof pendingContent === 'string' ? (
								<li
									aria-live="polite"
									className={cn(
										bubbleClassName,
										'bg-scheduled text-scheduled-foreground',
									)}
								>
									<span className="text-sm">Adding to queue…</span>
									<p className="whitespace-pre-wrap">{pendingContent}</p>
								</li>
							) : null}
							{data.futureMessages.map((m) => (
								<MessageForms key={m.id} message={m} sendNow={data.sendNow} />
							))}
						</ul>
					</>
				) : (
					<div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
						<span className="bg-card text-muted-foreground flex h-12 w-12 items-center justify-center rounded-2xl shadow-sm">
							<Icon name="message" size="md" aria-hidden="true" />
						</span>
						<p className="text-foreground font-semibold">
							{isPastFiltered
								? 'No messages match your search.'
								: 'No messages yet.'}
						</p>
						<p className="text-muted-foreground max-w-sm text-sm">
							{isPastFiltered
								? 'Try a different search or clear the filters to see everything.'
								: 'Write a short note of thanks below. It will be sent at the next scheduled time.'}
						</p>
					</div>
				)}
			</div>
			<div className="shrink-0 pt-2 pb-4 md:pb-6">
				<newMessageFetcher.Form method="POST" action="new">
					<input type="hidden" name="inline" value="yes" />
					<label htmlFor="new-message" className="sr-only">
						Add a new message
					</label>
					<div className="bg-field border-border focus-within:border-ring flex items-end gap-2 rounded-[1.75rem] border p-1 pl-3 shadow-[0_8px_24px_-12px_rgba(24,36,48,0.12)] transition-colors md:pl-2">
						<GrowWrap
							value={draft}
							className="flex-1 self-center after:max-h-[12.5rem] after:px-3 after:py-3 after:text-sm after:leading-6"
						>
							<textarea
								id="new-message"
								name="content"
								ref={newMessageInputRef}
								placeholder="Aa"
								rows={1}
								required
								readOnly={isCreating}
								enterKeyHint="enter"
								aria-keyshortcuts="Control+Enter Meta+Enter"
								onInput={(event) => setDraft(event.currentTarget.value)}
								onKeyDown={(event) => {
									if (
										event.key === 'Enter' &&
										(event.metaKey || event.ctrlKey) &&
										!isCreating &&
										!event.nativeEvent.isComposing
									) {
										event.preventDefault()
										event.currentTarget.form?.requestSubmit()
									}
								}}
								className="text-field-foreground placeholder:text-subtle-foreground max-h-[12.5rem] min-h-12 w-full resize-none overflow-y-auto bg-transparent px-3 py-3 text-sm leading-6 focus-visible:outline-none"
							/>
						</GrowWrap>
						<StatusButton
							status={isCreating ? 'pending' : 'idle'}
							type="submit"
							variant="brand"
							disabled={!hasDraft || isCreating}
							className="h-12 shrink-0 gap-2 px-5 text-sm"
						>
							<Icon name="check" size="sm" aria-hidden="true" />
							<span className="hidden sm:inline">Add to Queue</span>
							<span className="sm:hidden">Add</span>
						</StatusButton>
					</div>
				</newMessageFetcher.Form>
				{newMessageErrors ? (
					<div className="px-4 pt-2">
						<ErrorList errors={newMessageErrors} />
					</div>
				) : null}
			</div>
		</div>
	)
}

function MessageForms({
	message,
	sendNow,
}: {
	message: FutureMessage
	sendNow: LoaderData['sendNow']
}) {
	const updateContentFetcher = useFetcher<typeof updateMessageContentAction>()
	const sendNowFetcher = useFetcher<typeof action>()
	const deleteFetcher = useFetcher<typeof action>()
	const deleteSafeDelayMs = 150
	const [confirmDelete, setConfirmDelete] = useState(false)
	const [canDelete, setCanDelete] = useState(false)
	const [currentContent, setCurrentContent] = useState(message.content)
	const textareaRef = useRef<HTMLTextAreaElement | null>(null)
	const [updateContentForm, updateContentFields] = useForm({
		id: `message-form-${message.id}`,
		constraint: getZodConstraint(UpdateMessageContentSchema),
		defaultValue: { id: message.id, content: message.content },
		lastResult: updateContentFetcher.data?.result,
		onValidate({ formData }) {
			return parseWithZod(formData, { schema: UpdateMessageContentSchema })
		},
		shouldRevalidate: 'onBlur',
	})
	const scheduleLabel = message.sendAtDisplay ? (
		<>
			Scheduled for{' '}
			<time title={message.sendAtTime ?? undefined}>
				{message.sendAtDisplay}
			</time>
		</>
	) : (
		'Scheduled message'
	)
	const sendErrors = getResultErrors(sendNowFetcher.data?.result)
	const deleteErrors = getResultErrors(deleteFetcher.data?.result)
	const updateIsPending = updateContentFetcher.state !== 'idle'
	const sendIsPending = sendNowFetcher.state !== 'idle'
	const deleteIsPending = deleteFetcher.state !== 'idle'
	const textareaProps = getTextareaProps(updateContentFields.content)
	const hasEdits = currentContent !== message.content
	const showSaveButton = hasEdits || updateIsPending
	const isPending = updateIsPending || sendIsPending || deleteIsPending

	useEffect(() => {
		if (confirmDelete) {
			const timeout = setTimeout(() => {
				setCanDelete(true)
			}, deleteSafeDelayMs)
			return () => clearTimeout(timeout)
		}
		setCanDelete(false)
	}, [confirmDelete, deleteSafeDelayMs])

	const handleSendNow = () => {
		setConfirmDelete(false)
		const formData = new FormData()
		formData.set('intent', sendMessageActionIntent)
		formData.set('id', message.id)
		void sendNowFetcher.submit(formData, { method: 'POST' })
	}

	const handleEditMessage = () => {
		setConfirmDelete(false)
		setTimeout(() => textareaRef.current?.focus(), 0)
	}

	const handleDeleteSelect = (event: Event) => {
		if (!confirmDelete) {
			event.preventDefault()
			setConfirmDelete(true)
			return
		}
		if (!canDelete) {
			event.preventDefault()
			return
		}
		const formData = new FormData()
		formData.set('intent', deleteMessageActionIntent)
		formData.set('id', message.id)
		void deleteFetcher.submit(formData, { method: 'POST' })
		setConfirmDelete(false)
	}

	const errors = [
		...(updateContentForm.errors ?? []),
		...(updateContentFields.content.errors ?? []),
		...(sendErrors ?? []),
		...(deleteErrors ?? []),
	]

	return (
		<li className="flex w-full flex-col items-end gap-1 md:max-w-[35rem]">
			<div
				className={cn(
					bubbleClassName,
					'bg-scheduled text-scheduled-foreground gap-2 pt-2.5 md:pt-3',
					deleteIsPending && 'opacity-65',
				)}
			>
				<div className="flex items-center justify-between gap-3 text-sm">
					<p className="flex min-w-0 items-center gap-3 py-1.5">
						<Icon
							name="clock"
							size="sm"
							className="shrink-0"
							aria-hidden="true"
						/>
						<span>{scheduleLabel}</span>
					</p>
					<div className="-mr-3 flex shrink-0 items-center gap-0.5">
						<div className="h-9 w-9">
							{showSaveButton ? (
								<StatusButton
									form={updateContentForm.id}
									status={updateIsPending ? 'pending' : 'idle'}
									className="h-9 w-9 gap-0 text-current"
									size="icon"
									variant="ghost-inverse"
									type="submit"
									disabled={isPending}
									name="intent"
									value={updateMessageContentActionIntent}
								>
									<Icon name="check" size="sm" />
									<span className="sr-only">Save</span>
								</StatusButton>
							) : null}
						</div>
						<DropdownMenu
							onOpenChange={(open) => {
								if (!open) setConfirmDelete(false)
							}}
						>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost-inverse"
									size="icon"
									className="h-9 w-9 text-current hover:bg-white/15"
									aria-label="Message actions"
									disabled={isPending}
								>
									<Icon name="dots-horizontal" size="sm" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="end"
								sideOffset={2}
								className="w-64 rounded-[1.25rem] p-2"
							>
								<DropdownMenuItem
									className="gap-3 px-3 py-2.5 text-sm"
									disabled={sendIsPending || sendNow.disabled}
									onSelect={handleSendNow}
								>
									<Icon
										name="send"
										size="sm"
										className="text-muted-foreground shrink-0"
										aria-hidden="true"
									/>
									<span className="flex flex-col">
										Send Now
										{sendNow.reason ? (
											<span className="text-muted-foreground text-xs font-normal">
												{sendNow.reason}
											</span>
										) : null}
									</span>
								</DropdownMenuItem>
								<DropdownMenuItem
									className="gap-3 px-3 py-2.5 text-sm"
									onSelect={handleEditMessage}
								>
									<Icon
										name="pencil-1"
										size="sm"
										className="text-muted-foreground shrink-0"
										aria-hidden="true"
									/>
									Edit Message
								</DropdownMenuItem>
								<DropdownMenuItem
									className={cn(
										'gap-3 px-3 py-2.5 text-sm',
										confirmDelete &&
											'text-foreground-destructive focus:text-foreground-destructive',
									)}
									disabled={deleteIsPending}
									onSelect={handleDeleteSelect}
								>
									<Icon
										name={confirmDelete ? 'check' : 'trash'}
										size="sm"
										className={cn(
											'shrink-0',
											confirmDelete ? '' : 'text-muted-foreground',
										)}
										aria-hidden="true"
									/>
									{confirmDelete ? 'Confirm delete' : 'Delete'}
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
				<p aria-live="polite" className="min-h-4 text-xs">
					{sendIsPending
						? 'Sending…'
						: deleteIsPending
							? 'Deleting…'
							: updateIsPending
								? 'Saving…'
								: null}
				</p>
				<updateContentFetcher.Form
					method="POST"
					{...getFormProps(updateContentForm)}
				>
					<input type="hidden" name="id" value={message.id} />
					<label htmlFor={updateContentFields.content.id} className="sr-only">
						Message content
					</label>
					<GrowWrap
						value={currentContent}
						className="-mx-1 after:px-1 after:text-base after:leading-relaxed"
					>
						<textarea
							{...textareaProps}
							onInput={(event) => {
								setCurrentContent(event.currentTarget.value)
							}}
							ref={textareaRef}
							rows={1}
							readOnly={isPending}
							className="text-scheduled-foreground placeholder:text-scheduled-foreground/70 focus-visible:ring-scheduled-foreground/60 block w-full resize-none overflow-hidden rounded-lg bg-transparent px-1 text-base leading-relaxed focus-visible:ring-2 focus-visible:outline-none"
						/>
					</GrowWrap>
				</updateContentFetcher.Form>
			</div>
			{errors.length ? (
				<div className="px-3">
					<ErrorList id={updateContentForm.errorId} errors={errors} />
				</div>
			) : null}
		</li>
	)
}

function getResultErrors(
	result:
		| { error?: Record<string, Array<string | null | undefined> | null> }
		| null
		| undefined,
) {
	if (!result?.error) return null
	return Object.values(result.error).flat().filter(Boolean)
}

export function ErrorBoundary() {
	return (
		<GeneralErrorBoundary
			statusHandlers={{
				403: () => (
					<ErrorMessage
						eyebrow="Error 403"
						title="You are not allowed to do that"
					/>
				),
				404: ({ params }) => (
					<ErrorMessage
						eyebrow="Error 404"
						title="Recipient not found"
						description={`No recipient with the id "${params.recipientId}" exists.`}
					/>
				),
			}}
		/>
	)
}
