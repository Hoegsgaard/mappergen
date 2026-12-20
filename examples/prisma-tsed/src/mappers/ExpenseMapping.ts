import type { Expense, ExpenseStatus, Prisma, User } from '@prisma/client';
import { getMapper } from 'mappergen';

import {
	ExpenseInputModel,
	ExpenseOutputModel,
	type ExpenseStatusOutput,
} from '../models/ExpenseModels.js';

export const expenseInclude = { include: { user: true } } satisfies {
	include: Prisma.ExpenseInclude;
};
export type ExpenseRow = Expense & { user: User };

/** The ids the request supplies for a new expense, next to the body. */
export interface ExpenseOwner {
	userId: string;
	organisationId: string;
}

/** @mapper */
export abstract class ExpenseMapping {
	/**
	 * `status` finds toStatus and `createdAt` finds toIso by their types; `note` is
	 * `string | null` in the database and optional in the API, which is bridged.
	 * @map amount = toAmount(amountCents)
	 * @map userEmail = user.email
	 */
	abstract toOutput(source: ExpenseRow): ExpenseOutputModel;

	abstract toOutputs(source: ExpenseRow[]): ExpenseOutputModel[];

	/**
	 * @map active = ACTIVE
	 * @map done = COMPLETED
	 * @map cancelled = CANCELLED
	 */
	abstract toStatus(source: ExpenseStatus): ExpenseStatusOutput;

	/**
	 * The body and the owner's ids become one create input. Columns with a database
	 * default are optional in Prisma's input and are left to the database by `@ignore *`.
	 * @ignore *
	 * @map amountCents = toCents(input.amount)
	 */
	abstract toCreateInput(
		input: ExpenseInputModel,
		owner: ExpenseOwner,
	): Prisma.ExpenseUncheckedCreateInput;

	toAmount(cents: number): number {
		return cents / 100;
	}

	toCents(amount: number): number {
		return Math.round(amount * 100);
	}

	toIso(value: Date): string {
		return value.toISOString();
	}
}

export const expenseMapping = getMapper(ExpenseMapping);
