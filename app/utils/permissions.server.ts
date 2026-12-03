import { data as json } from 'react-router'
import { requireUserId } from './auth.server.ts'
import { db } from './db.server.ts'
import { type PermissionString, parsePermissionString } from './user.ts'

export async function requireUserWithPermission(
	request: Request,
	permission: PermissionString,
) {
	const userId = await requireUserId(request)
	const permissionData = parsePermissionString(permission)
	const user = await db
		.selectFrom('User')
		.innerJoin('_RoleToUser', '_RoleToUser.B', 'User.id')
		.innerJoin('Role', 'Role.id', '_RoleToUser.A')
		.innerJoin('_PermissionToRole', '_PermissionToRole.B', 'Role.id')
		.innerJoin('Permission', 'Permission.id', '_PermissionToRole.A')
		.select('User.id')
		.where('User.id', '=', userId)
		.where('Permission.action', '=', permissionData.action)
		.where('Permission.entity', '=', permissionData.entity)
		.where((eb) =>
			permissionData.access?.length
				? eb('Permission.access', 'in', permissionData.access)
				: eb.val(true),
		)
		.executeTakeFirst()
	if (!user) {
		throw json(
			{
				error: 'Unauthorized',
				requiredPermission: permissionData,
				message: `Unauthorized: required permissions: ${permission}`,
			},
			{ status: 403 },
		)
	}
	return user.id
}

export async function requireUserWithRole(request: Request, name: string) {
	const userId = await requireUserId(request)
	const user = await db
		.selectFrom('User')
		.innerJoin('_RoleToUser', '_RoleToUser.B', 'User.id')
		.innerJoin('Role', 'Role.id', '_RoleToUser.A')
		.select('User.id')
		.where('User.id', '=', userId)
		.where('Role.name', '=', name)
		.executeTakeFirst()
	if (!user) {
		throw json(
			{
				error: 'Unauthorized',
				requiredRole: name,
				message: `Unauthorized: required role: ${name}`,
			},
			{ status: 403 },
		)
	}
	return user.id
}
