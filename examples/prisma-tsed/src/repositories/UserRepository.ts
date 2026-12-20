import { PrismaClient } from '@prisma/client';
import { Inject, Injectable } from '@tsed/di';

import { userInclude, userMapping } from '../mappers/UserMapping.js';
import type { UserOutputModel } from '../models/UserModels.js';

@Injectable()
export class UserRepository {
	@Inject()
	private prisma!: PrismaClient;

	async list(): Promise<UserOutputModel[]> {
		return userMapping.toOutputs(await this.prisma.user.findMany(userInclude));
	}

	async get(id: string): Promise<UserOutputModel> {
		const row = await this.prisma.user.findUniqueOrThrow({ where: { id }, ...userInclude });
		return userMapping.toOutput(row);
	}

	/** Bring a model the caller holds up to date with the database. */
	async refresh(model: UserOutputModel): Promise<void> {
		const row = await this.prisma.user.findUniqueOrThrow({
			where: { id: model.id },
			...userInclude,
		});
		userMapping.update(model, row);
	}
}
