export const TABLES: ReadonlyArray<{ name: string; key: readonly string[] }> = [
	{ name: 'Role', key: ['id'] },
	{ name: 'Permission', key: ['id'] },
	{ name: 'User', key: ['id'] },
	{ name: 'Password', key: ['userId'] },
	{ name: '_RoleToUser', key: ['A', 'B'] },
	{ name: '_PermissionToRole', key: ['A', 'B'] },
	{ name: 'Verification', key: ['id'] },
	{ name: 'Recipient', key: ['id'] },
	{ name: 'Message', key: ['id'] },
	{ name: 'SendClaim', key: ['key'] },
	{ name: 'SourceNumber', key: ['id'] },
	{ name: 'OptOut', key: ['id'] },
]
