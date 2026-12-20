import { Property, Required } from '@tsed/schema';

export class UserOutputModel {
	@Property()
	id!: string;

	@Property()
	email!: string;

	@Property()
	firstName!: string;

	@Property()
	lastName!: string;

	@Property()
	createdAt!: Date;

	@Property()
	orgId!: string;

	@Property()
	orgName!: string;
}

export class UserInputModel {
	@Required()
	email!: string;

	@Required()
	firstName!: string;

	@Required()
	lastName!: string;
}
