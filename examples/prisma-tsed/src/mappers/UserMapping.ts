import type { Organisation, Prisma, User } from '@prisma/client';
import { getMapper } from 'mappergen';

import { UserOutputModel } from '../models/UserModels.js';

export const userInclude = { include: { organisation: true } } satisfies {
	include: Prisma.UserInclude;
};

// With the generated client this is `Prisma.UserGetPayload<typeof userInclude>`, which
// spells out the same shape; the stub client has no payload helper.
export type UserRow = User & { organisation: Organisation };

/** @mapper */
export abstract class UserMapping {
	/**
	 * `passwordHash` and `organisationId` have no target and are left behind.
	 * @map orgId = organisation.id
	 * @map orgName = organisation.name
	 */
	abstract toOutput(source: UserRow): UserOutputModel;

	abstract toOutputs(source: UserRow[]): UserOutputModel[];

	/**
	 * Refresh a model the request already holds, with the same rules as toOutput.
	 * @inverse toOutput
	 * @map orgId = organisation.id
	 * @map orgName = organisation.name
	 */
	abstract update(target: UserOutputModel, source: UserRow): void;
}

export const userMapping = getMapper(UserMapping);
