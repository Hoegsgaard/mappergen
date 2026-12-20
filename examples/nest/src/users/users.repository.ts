import { Injectable } from '@nestjs/common';

import type { UserRecord } from './user.record.js';

/** Stands in for the ORM; the shape of the records is what matters here. */
@Injectable()
export class UsersRepository {
	private readonly records: UserRecord[] = [
		{
			id: 'u1',
			email: 'ada@example.com',
			passwordHash: 'never leaves this layer',
			givenName: 'Ada',
			familyName: 'Lovelace',
			roles: [{ code: 'admin', grantedAt: new Date('2024-01-02T00:00:00Z') }],
			lastLoginAt: null,
		},
	];

	async findAll(): Promise<UserRecord[]> {
		return this.records;
	}

	async findById(id: string): Promise<UserRecord | undefined> {
		return this.records.find((record) => record.id === id);
	}

	async save(record: UserRecord): Promise<UserRecord> {
		return record;
	}
}
