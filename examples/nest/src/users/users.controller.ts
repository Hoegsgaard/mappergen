import { Body, Controller, Get, Param, Patch } from '@nestjs/common';

import type { UpdateUserDto, UserDto } from './user.dto.js';
import { UsersService } from './users.service.js';

@Controller('users')
export class UsersController {
	constructor(private readonly users: UsersService) {}

	@Get()
	list(): Promise<UserDto[]> {
		return this.users.list();
	}

	@Get(':id')
	get(@Param('id') id: string): Promise<UserDto> {
		return this.users.get(id);
	}

	@Patch(':id')
	update(@Param('id') id: string, @Body() changes: UpdateUserDto): Promise<UserDto> {
		return this.users.update(id, changes);
	}
}
