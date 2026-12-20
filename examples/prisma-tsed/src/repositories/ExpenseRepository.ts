import { PrismaClient } from '@prisma/client';
import { Inject, Injectable } from '@tsed/di';

import { expenseInclude, expenseMapping, type ExpenseOwner } from '../mappers/ExpenseMapping.js';
import type { ExpenseInputModel, ExpenseOutputModel } from '../models/ExpenseModels.js';

@Injectable()
export class ExpenseRepository {
	@Inject()
	private prisma!: PrismaClient;

	async list(): Promise<ExpenseOutputModel[]> {
		const rows = await this.prisma.expense.findMany(expenseInclude);
		return expenseMapping.toOutputs(rows);
	}

	async create(input: ExpenseInputModel, owner: ExpenseOwner): Promise<ExpenseOutputModel> {
		const row = await this.prisma.expense.create({
			data: expenseMapping.toCreateInput(input, owner),
			...expenseInclude,
		});
		return expenseMapping.toOutput(row);
	}
}
