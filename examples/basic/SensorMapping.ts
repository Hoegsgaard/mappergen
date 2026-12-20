import { getMapper } from 'mappergen';

import { UserDto, type UserRow } from './UserMapping.js';

// No framework, ORM or decorators on the models.
export interface PlacementRow {
	building: string;
	room: string;
	wiringNotes: string;
}

export interface SensorRow {
	id: string;
	sensorName: string;
	reading: string;
	description: string | null;
	owner: UserRow | null;
	placement: PlacementRow;
	tags: string[];
	observers: UserRow[];
	internalNote: string;
}

export class PlacementDto {
	building!: string;
	room!: string;
}

export class SensorDto {
	id!: string;
	name!: string;
	reading!: number;
	// MapperGen bridges `string | null` from the row into this optional field without
	// a converter; a null row value leaves it undefined.
	description?: string;
	owner?: UserDto;
	placement!: PlacementDto;
	tags!: string[];
	observers!: UserDto[];
}

/** @mapper */
export abstract class SensorMapping {
	/**
	 * @map name = sensorName
	 * @map reading = toNumber(reading)
	 * @map owner = UserMapping.toDto(owner)
	 * @map placement = toPlacement(placement)
	 * @map observers = UserMapping.toDto(observers)
	 */
	abstract toDto(source: SensorRow): SensorDto;

	abstract toPlacement(source: PlacementRow): PlacementDto;

	protected toNumber(value: string): number {
		return Number(value);
	}
}

export const sensorMapping = getMapper(SensorMapping);
