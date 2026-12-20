import { Enum, Integer, Property, Required } from '@tsed/schema';

export type ExpenseStatusOutput = 'active' | 'done' | 'cancelled';

export class ExpenseOutputModel {
	@Property()
	id!: string;

	/** In currency units; the database keeps cents. */
	@Property()
	amount!: number;

	@Property()
	currency!: string;

	@Property()
	note?: string;

	@Enum('active', 'done', 'cancelled')
	status!: ExpenseStatusOutput;

	/** ISO 8601. */
	@Property()
	createdAt!: string;

	@Property()
	userEmail!: string;
}

export class ExpenseInputModel {
	@Required()
	amount!: number;

	@Property()
	currency?: string;

	@Property()
	note?: string;

	@Integer()
	@Property()
	installments?: number;
}
