import { RoleDto, UserDto } from './user.dto.js';
import type { RoleRecord, UserRecord } from './user.record.js';

/** @mapper */
export abstract class UserMapping {
	/**
	 * @map firstName = givenName
	 * @map lastName = familyName
	 */
	abstract toDto(source: UserRecord): UserDto;

	abstract toDtos(source: UserRecord[]): UserDto[];

	abstract toRole(source: RoleRecord): RoleDto;

	toIso(value: Date): string {
		return value.toISOString();
	}
}
