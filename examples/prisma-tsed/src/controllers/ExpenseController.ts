import { BodyParams, Controller, PathParams } from '@tsed/common';
import { Inject } from '@tsed/di';
import { Get, Post, Returns } from '@tsed/schema';

import { ExpenseInputModel, ExpenseOutputModel } from '../models/ExpenseModels.js';
import { ExpenseRepository } from '../repositories/ExpenseRepository.js';

@Controller('/organisations/:organisationId/users/:userId/expenses')
export class ExpenseController {
	@Inject()
	private expenses!: ExpenseRepository;

	@Get('/')
	@(Returns(200, Array).Of(ExpenseOutputModel))
	list(): Promise<ExpenseOutputModel[]> {
		return this.expenses.list();
	}

	@Post('/')
	@Returns(201, ExpenseOutputModel)
	create(
		@PathParams('organisationId') organisationId: string,
		@PathParams('userId') userId: string,
		@BodyParams() input: ExpenseInputModel,
	): Promise<ExpenseOutputModel> {
		return this.expenses.create(input, { userId, organisationId });
	}
}
