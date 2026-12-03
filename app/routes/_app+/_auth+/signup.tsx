import {
	getFormProps,
	getInputProps,
	getSelectProps,
	useForm,
} from '@conform-to/react'
import { getZodConstraint, parseWithZod } from '@conform-to/zod/v4'
import {
	data as json,
	redirect,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	type MetaFunction,
	Form,
	Link,
	useActionData,
	useLoaderData,
} from 'react-router'
import { HoneypotInputs } from 'remix-utils/honeypot/react'
import { z } from 'zod'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import {
	FormActions,
	FormPage,
	authPageHandle,
} from '#app/components/form-page.tsx'
import { ErrorList, Field, SelectField } from '#app/components/forms.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import {
	countryCodeLabel,
	countryCodes,
	defaultCountryCode,
	OTHER_COUNTRY_CODE,
	splitPhoneNumber,
} from '#app/utils/country-codes.ts'
import { db } from '#app/utils/db.server.ts'
import { checkHoneypot } from '#app/utils/honeypot.server.ts'
import { useIsPending } from '#app/utils/misc.tsx'
import { sendText } from '#app/utils/text.server.js'
import { PhoneNumberSchema } from '#app/utils/user-validation.ts'
import { prepareVerification } from './verify.server.ts'

const SignupSchema = z.object({
	countryCode: z.string().min(1, 'Country code is required'),
	phoneNumber: PhoneNumberSchema,
})

export const handle = authPageHandle

/**
 * The landing page's "Get started" form sends the visitor here with the
 * number they typed, so it is used to prefill the form.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	const typed = new URL(request.url).searchParams.get('phoneNumber')?.trim()
	const defaultValue: { countryCode: string; phoneNumber?: string } = {
		countryCode: defaultCountryCode,
	}
	if (typed) {
		const split = typed.startsWith('+') ? splitPhoneNumber(typed) : null
		// Only split when the dial code is one the select can show.
		if (split && split.countryCode !== OTHER_COUNTRY_CODE) {
			defaultValue.countryCode = split.countryCode
			defaultValue.phoneNumber = split.national
		} else {
			defaultValue.phoneNumber = typed
		}
	}
	return json({ defaultValue })
}

export async function action({ request }: ActionFunctionArgs) {
	const formData = await request.formData()

	await checkHoneypot(formData)

	const submission = await parseWithZod(formData, {
		schema: SignupSchema.superRefine(async (data, ctx) => {
			const digitsOnly = data.phoneNumber.replace(/\D/g, '')
			const fullPhoneNumber = `${data.countryCode}${digitsOnly}`.replace(
				/\s+/g,
				'',
			)
			const existingUser = await db
				.selectFrom('User')
				.select('id')
				.where('phoneNumber', '=', fullPhoneNumber)
				.executeTakeFirst()
			if (existingUser) {
				ctx.addIssue({
					path: ['phoneNumber'],
					code: z.ZodIssueCode.custom,
					message: 'A user already exists with this phone number',
				})
				return
			}
		}),
		async: true,
	})
	if (submission.status !== 'success') {
		return json(
			{ result: submission.reply() },
			{ status: submission.status === 'error' ? 400 : 200 },
		)
	}

	if (process.env.PRE_LAUNCH === 'true') {
		return json({
			result: submission.reply({
				formErrors: [
					`This app is still in the pre-launch phase and you cannot sign up yet. Please check back later!`,
				],
			}),
		})
	}

	const { phoneNumber, countryCode } = submission.value
	const digitsOnly = phoneNumber.replace(/\D/g, '')
	const fullPhoneNumber = `${countryCode}${digitsOnly}`.replace(/\s+/g, '')
	const { verifyUrl, redirectTo, otp } = await prepareVerification({
		period: 10 * 60,
		request,
		type: 'onboarding',
		target: fullPhoneNumber,
	})

	const response = await sendText({
		to: fullPhoneNumber,
		message: `Welcome to GratiText!\nHere's your verification code: ${otp}\n\nOr click the link to get started: ${verifyUrl}`,
	})

	if (response.status === 'success') {
		return redirect(redirectTo.toString())
	} else {
		return json(
			{ result: submission.reply({ formErrors: [response.error] }) },
			{ status: 500 },
		)
	}
}

export const meta: MetaFunction = () => {
	return [{ title: 'Sign Up | GratiText' }]
}

export default function SignupRoute() {
	const { defaultValue } = useLoaderData<typeof loader>()
	const actionData = useActionData<typeof action>()
	const isPending = useIsPending()

	const [form, fields] = useForm({
		id: 'signup-form',
		constraint: getZodConstraint(SignupSchema),
		defaultValue,
		lastResult: actionData?.result,
		onValidate({ formData }) {
			const result = parseWithZod(formData, { schema: SignupSchema })
			return result
		},
		shouldRevalidate: 'onBlur',
	})

	return (
		<FormPage
			title="Create and Nurture Lasting Bonds With Your Loved Ones"
			description="Please enter your phone number along with your country code"
			footer={
				<p>
					Already have an account? <Link to="/login">Log in</Link>
				</p>
			}
		>
			<Form
				method="POST"
				{...getFormProps(form)}
				className="flex flex-1 flex-col"
			>
				<HoneypotInputs />
				<div className="grid gap-x-4 md:grid-cols-2">
					<SelectField
						labelProps={{ children: 'Country Code' }}
						selectProps={{
							...getSelectProps(fields.countryCode),
							children: countryCodes.map((code) => (
								<option key={`${code.value}-${code.name}`} value={code.value}>
									{countryCodeLabel(code)}
								</option>
							)),
						}}
						errors={fields.countryCode.errors}
					/>
					<Field
						labelProps={{
							htmlFor: fields.phoneNumber.id,
							children: 'Phone Number',
						}}
						inputProps={{
							...getInputProps(fields.phoneNumber, { type: 'tel' }),
							autoFocus: true,
							autoComplete: 'tel',
							placeholder: '123 456 7890',
						}}
						errors={fields.phoneNumber.errors}
					/>
				</div>
				<ErrorList errors={form.errors} id={form.errorId} />
				<FormActions>
					<StatusButton
						variant="brand"
						size="lg"
						status={isPending ? 'pending' : (form.status ?? 'idle')}
						type="submit"
						disabled={isPending}
					>
						Continue
						<Icon name="arrow-right" size="sm" aria-hidden="true" />
					</StatusButton>
				</FormActions>
			</Form>
		</FormPage>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
