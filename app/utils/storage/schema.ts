import type { ColumnType, Generated } from 'kysely'

type DateTimeColumn = ColumnType<Date, Date | string, Date | string>
type OptionalDateTimeColumn = ColumnType<
	Date | null,
	Date | string | null | undefined,
	Date | string | null
>
type OptionalStringColumn = ColumnType<
	string | null,
	string | null | undefined,
	string | null
>
type BooleanColumn = ColumnType<boolean, boolean | number, boolean | number>
type DefaultBooleanColumn = ColumnType<
	boolean,
	boolean | number | undefined,
	boolean | number
>

export interface DB {
	User: {
		id: string
		phoneNumber: string
		username: string
		name: OptionalStringColumn
		stripeId: OptionalStringColumn
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
	}
	Password: {
		hash: string
		userId: string
	}
	Session: {
		id: string
		expirationDate: DateTimeColumn
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
		userId: string
	}
	Permission: {
		id: string
		action: string
		entity: string
		access: string
		description: Generated<string>
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
	}
	Role: {
		id: string
		name: string
		description: Generated<string>
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
	}
	Verification: {
		id: string
		createdAt: Generated<DateTimeColumn>
		type: string
		target: string
		secret: string
		algorithm: string
		digits: number
		period: number
		charSet: string
		expiresAt: OptionalDateTimeColumn
	}
	Recipient: {
		id: string
		name: string
		phoneNumber: string
		verified: BooleanColumn
		scheduleCron: string
		timeZone: string
		prevScheduledAt: OptionalDateTimeColumn
		nextScheduledAt: OptionalDateTimeColumn
		lastRemindedAt: OptionalDateTimeColumn
		lastSentAt: OptionalDateTimeColumn
		disabled: DefaultBooleanColumn
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
		userId: string
	}
	Message: {
		id: string
		content: string
		sentAt: OptionalDateTimeColumn
		order: number
		twilioId: OptionalStringColumn
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
		recipientId: string
	}
	SourceNumber: {
		id: string
		phoneNumber: string
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
	}
	OptOut: {
		id: string
		phoneNumber: string
		createdAt: Generated<DateTimeColumn>
		updatedAt: DateTimeColumn
	}
	_PermissionToRole: {
		A: string
		B: string
	}
	_RoleToUser: {
		A: string
		B: string
	}
}
