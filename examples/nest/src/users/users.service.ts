import { Injectable, NotFoundException } from '@nestjs/common';

import type { UpdateUserDto, UserDto } from './user.dto.js';
import { UserMapping } from './user.mapping.js';
import { UsersRepository } from './users.repository.js';

@Injectable()
export class UsersService {
	constructor(
		private readonly users: UsersRepository,
		private readonly mapping: UserMapping,
	) {}

	async list(): Promise<UserDto[]> {
		return this.mapping.toDtos(await this.users.findAll());
	}

	async get(id: string): Promise<UserDto> {
		const record = await this.users.findById(id);
		if (!record) throw new NotFoundException();
		return this.mapping.toDto(record);
	}

	async update(id: string, changes: UpdateUserDto): Promise<UserDto> {
		const record = await this.users.findById(id);
		if (!record) throw new NotFoundException();
		if (changes.firstName !== undefined) record.givenName = changes.firstName;
		if (changes.lastName !== undefined) record.familyName = changes.lastName;
		return this.mapping.toDto(await this.users.save(record));
	}
}
