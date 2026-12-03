import { invariantResponse } from '@epic-web/invariant'
import { z } from 'zod'
import { cache, cachified } from './cache.server.ts'
import { fetchStripe } from './credential-fetch.server.ts'

function requiredConfig(name: string) {
	const value = process.env[name]
	if (!value) throw new Error(`${name} is required for this Stripe feature.`)
	return value
}

const SessionSchema = z.object({
	customer: z.string(),
	client_reference_id: z.string().nullable().optional(),
	customer_details: z
		.object({
			phone: z.string().nullable().optional(),
		})
		.nullable()
		.optional(),
})

const StripeErrorResponseSchema = z.object({
	error: z
		.object({
			code: z.string().nullish(),
			type: z.string().nullish(),
		})
		.optional(),
})

const checkoutSessionIdPattern = /^cs_(test|live)_[A-Za-z0-9]+$/

async function logStripeFailure(response: Response) {
	const body: unknown = await response.json().catch(() => null)
	const result = StripeErrorResponseSchema.safeParse(body)
	console.error('Stripe request failed', {
		status: response.status,
		code: result.success ? (result.data.error?.code ?? null) : null,
		type: result.success ? (result.data.error?.type ?? null) : null,
	})
}

function normalizePhoneNumber(value: string) {
	return value.replace(/\D/g, '')
}

export async function getCustomerIdFromSession(
	sessionId: string,
	owner: { userId: string; phoneNumber: string },
) {
	invariantResponse(checkoutSessionIdPattern.test(sessionId), 'Invalid session', {
		status: 400,
	})

	const response = await fetchStripe(
		`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
		{ headers: {} },
	)
	if (!response.ok) {
		await logStripeFailure(response)
		throw new Error('Failed to retrieve session details')
	}
	const json = await response.json()

	const result = SessionSchema.safeParse(json)
	invariantResponse(result.success, () => result.error?.issues.join('\n') ?? '')
	if (
		result.data.client_reference_id != null &&
		result.data.client_reference_id !== owner.userId
	) {
		throw new Response('Invalid session', { status: 403 })
	}
	const sessionPhone = result.data.customer_details?.phone
	if (
		sessionPhone != null &&
		normalizePhoneNumber(sessionPhone) !==
			normalizePhoneNumber(owner.phoneNumber)
	) {
		throw new Response('Invalid session', { status: 403 })
	}

	return result.data.customer
}

const SubscriptionSchema = z.object({
	data: z.array(
		z.object({
			cancel_at: z.number().nullable(),
			items: z.object({
				data: z.array(
					z.object({
						plan: z.object({ product: z.string() }),
					}),
				),
			}),
		}),
	),
})

const ProductsSchema = z.array(z.enum(['basic', 'premium']))
const ProductsDataSchema = z.object({
	products: ProductsSchema,
	cancelAt: z.number().nullable(),
})

export async function getCustomerProducts(customerId: string) {
	const productMap: Record<string, 'basic' | 'premium'> = {
		[requiredConfig('STRIPE_BASIC_PRODUCT')]: 'basic',
		[requiredConfig('STRIPE_PREMIUM_PRODUCT')]: 'premium',
	}
	const productsData = await cachified({
		key: `customer-products-${customerId}`,
		cache,
		checkValue: ProductsDataSchema,
		ttl: 1000 * 10,
		swr: 1000 * 60 * 60 * 24 * 7,
		getFreshValue: async () => {
			const params = new URLSearchParams({
				customer: customerId,
			})
			const response = await fetchStripe(
				`https://api.stripe.com/v1/subscriptions?${params}`,
				{ headers: {} },
			)
			if (!response.ok) {
				await logStripeFailure(response)
				throw new Error('Failed to retrieve customer products')
			}
			const json = await response.json()
			const { data } = SubscriptionSchema.parse(json)
			const products = data
				.flatMap((d) => d.items.data.map((i) => productMap[i.plan.product]))
				.filter(Boolean)
			const cancelAt =
				data
					.map((d) => d.cancel_at)
					.filter(Boolean)
					.sort()[0] ?? null
			return { products, cancelAt }
		},
	})

	return productsData
}

export type SubscriptionTier = 'none' | 'basic' | 'premium'

export async function getSubscriptionTier(
	stripeId: string | null | undefined,
): Promise<SubscriptionTier> {
	if (!stripeId) return 'none'
	const { products } = await getCustomerProducts(stripeId)
	if (products.includes('premium')) return 'premium'
	if (products.includes('basic')) return 'basic'
	return 'none'
}

const BillingPortalSessionSchema = z.object({
	url: z.string(),
})

export async function createCustomerPortalSession(
	customerId: string,
	{ returnUrl }: { returnUrl: string },
) {
	const response = await fetchStripe(
		'https://api.stripe.com/v1/billing_portal/sessions',
		{
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({
				customer: customerId,
				return_url: returnUrl,
			}),
		},
	)

	if (!response.ok) {
		await logStripeFailure(response)
		throw new Error('Failed to create customer portal session')
	}

	const json = await response.json()

	const result = BillingPortalSessionSchema.safeParse(json)
	invariantResponse(result.success, () => result.error?.issues.join('\n') ?? '')

	return result.data
}
