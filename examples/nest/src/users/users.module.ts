import { Module } from '@nestjs/common';
import { getMapper } from 'mappergen';

import { UserMapping } from './user.mapping.js';
import { UsersController } from './users.controller.js';
import { UsersRepository } from './users.repository.js';
import { UsersService } from './users.service.js';

@Module({
	controllers: [UsersController],
	providers: [
		UsersRepository,
		UsersService,
		// The generated mapper is a provider like any other, injected by its class.
		{ provide: UserMapping, useFactory: () => getMapper(UserMapping) },
	],
	exports: [UsersService],
})
export class UsersModule {}
