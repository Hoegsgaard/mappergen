/** What the data layer returns, whichever ORM is behind it. */
export interface UserRecord {
	id: string;
	email: string;
	passwordHash: string;
	givenName: string;
	familyName: string;
	roles: RoleRecord[];
	lastLoginAt: Date | null;
}

export interface RoleRecord {
	code: string;
	grantedAt: Date;
}
