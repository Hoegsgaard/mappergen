// What `prisma generate` declares for prisma/schema.prisma, cut down to what the example
// uses. Not part of the example: in a real project the generated client is imported.
declare module '@prisma/client' {
	export type Organisation = { id: string; name: string };

	export type User = {
		id: string;
		email: string;
		passwordHash: string;
		firstName: string;
		lastName: string;
		createdAt: Date;
		organisationId: string;
	};

	export const ExpenseStatus: {
		ACTIVE: 'ACTIVE';
		COMPLETED: 'COMPLETED';
		CANCELLED: 'CANCELLED';
	};
	export type ExpenseStatus = (typeof ExpenseStatus)[keyof typeof ExpenseStatus];

	export type Expense = {
		id: string;
		amountCents: number;
		currency: string;
		note: string | null;
		status: ExpenseStatus;
		createdAt: Date;
		userId: string;
		organisationId: string;
	};

	export namespace Prisma {
		/** Every column with a default or a relation id is optional, as Prisma declares it. */
		export type ExpenseUncheckedCreateInput = {
			id?: string;
			amountCents: number;
			currency?: string;
			note?: string | null;
			status?: ExpenseStatus;
			createdAt?: Date | string;
			userId: string;
			organisationId: string;
		};
		export type UserInclude = { organisation?: boolean };
		export type ExpenseInclude = { user?: boolean };
	}

	export class PrismaClient {
		user: {
			findMany(args: {
				include: { organisation: true };
			}): Promise<(User & { organisation: Organisation })[]>;
			findUniqueOrThrow(args: {
				where: { id: string };
				include: { organisation: true };
			}): Promise<User & { organisation: Organisation }>;
		};
		expense: {
			findMany(args: { include: { user: true } }): Promise<(Expense & { user: User })[]>;
			create(args: {
				data: Prisma.ExpenseUncheckedCreateInput;
				include: { user: true };
			}): Promise<Expense & { user: User }>;
		};
	}
}
