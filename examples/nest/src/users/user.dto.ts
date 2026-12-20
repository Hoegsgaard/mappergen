export class RoleDto {
	code!: string;
	grantedAt!: string;
}

export class UserDto {
	id!: string;
	email!: string;
	firstName!: string;
	lastName!: string;
	roles!: RoleDto[];
	lastLoginAt?: string;
}

export class UpdateUserDto {
	firstName?: string;
	lastName?: string;
}
