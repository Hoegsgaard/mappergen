// Time generated mappers against handwritten ones over several shapes: a flat object with
// nested objects and lists, collections of every kind, a nested target, an update and a
// union source. Each pair maps the same data to the same result.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from '@typescript/typescript6';
import { generate } from 'mappergen/compiler';

const dir = mkdtempSync(join(tmpdir(), 'mappergen-bench-'));
try {
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ type: 'module', dependencies: { mappergen: '*' } }),
	);
	writeFileSync(
		join(dir, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: {
				strict: true,
				target: 'ES2022',
				module: 'NodeNext',
				moduleResolution: 'NodeNext',
				types: [],
				paths: { mappergen: [new URL('../dist/runtime.d.ts', import.meta.url).pathname] },
			},
			include: ['*.ts'],
		}),
	);
	writeFileSync(
		join(dir, 'Mapper.ts'),
		`import { getMapper } from 'mappergen';
export interface UserRow { id: string; email: string; passwordHash: string }
export interface UserDto { id: string; email: string }
export interface SensorRow {
  id: string; sensorName: string; reading: string; description: string | null;
  owner: UserRow; tags: string[]; observers: UserRow[]; installedAt: Date; internalNote: string;
}
export interface SensorDto {
  id: string; name: string; reading: number; description?: string;
  owner: UserDto; tags: string[]; observers: UserDto[]; installedAt: string;
}
export interface BagRow { ids: Set<string>; scores: Map<string, number>; counts: Record<string, number>; users: Record<string, UserRow> }
export interface BagDto { ids: Set<string>; scores: Map<string, number>; counts: Record<string, number>; users: Record<string, UserDto> }
export interface FlatRow { id: string; street: string; city: string; zip: string; lat: number; lng: number }
export interface NestedDto { id: string; address: { street: string; city: string; zip: string; geo: { lat: number; lng: number } } }
export interface Circle { kind: 'circle'; radius: number }
export interface Square { kind: 'square'; side: number }
export type Shape = Circle | Square;
export interface CircleDto { kind: 'circle'; area: number }
export interface SquareDto { kind: 'square'; area: number }
export type ShapeDto = CircleDto | SquareDto;
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = sensorName
   * @map reading = toNumber(reading)
   */
  abstract toDto(source: SensorRow): SensorDto;
  /**
   * @map name = sensorName
   * @map reading = toNumber(reading)
   */
  abstract update(target: SensorDto, source: SensorRow): void;
  abstract toUser(source: UserRow): UserDto;
  abstract toBag(source: BagRow): BagDto;
  /**
   * @map address.street = street
   * @map address.geo.lat = lat
   */
  abstract toNested(source: FlatRow): NestedDto;
  abstract toShape(source: Shape): ShapeDto;
  /** @map area = circleArea(.) */
  abstract toCircle(source: Circle): CircleDto;
  /** @map area = squareArea(.) */
  abstract toSquare(source: Square): SquareDto;
  toNumber(value: string): number { return Number(value); }
  toIso(value: Date): string { return value.toISOString(); }
  circleArea(source: Circle): number { return Math.PI * source.radius * source.radius; }
  squareArea(source: Square): number { return source.side * source.side; }
}
export const mapper = getMapper(Mapper);
`,
	);
	const [code] = generate(ts, join(dir, 'tsconfig.json')).values();
	const js = ts
		.transpileModule(code, {
			compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
		})
		.outputText.replace(
			"from 'mappergen'",
			`from ${JSON.stringify(new URL('../dist/runtime.js', import.meta.url).href)}`,
		);
	writeFileSync(join(dir, 'Mapper.mjs'), js);
	const { mapper } = await import(pathToFileURL(join(dir, 'Mapper.mjs')).href);

	const toUser = (user) => ({ id: user.id, email: user.email });
	const handwritten = {
		flat: (source) => ({
			id: source.id,
			name: source.sensorName,
			reading: Number(source.reading),
			...(source.description != null ? { description: source.description } : {}),
			owner: toUser(source.owner),
			tags: [...source.tags],
			observers: source.observers.map(toUser),
			installedAt: source.installedAt.toISOString(),
		}),
		update: (target, source) => {
			target.id = source.id;
			target.name = source.sensorName;
			target.reading = Number(source.reading);
			if (source.description != null) target.description = source.description;
			else delete target.description;
			target.owner = toUser(source.owner);
			target.tags = [...source.tags];
			target.observers = source.observers.map(toUser);
			target.installedAt = source.installedAt.toISOString();
		},
		collections: (source) => {
			const users = {};
			for (const key in source.users) users[key] = toUser(source.users[key]);
			return {
				ids: new Set(source.ids),
				scores: new Map(source.scores),
				counts: { ...source.counts },
				users,
			};
		},
		nested: (source) => ({
			id: source.id,
			address: {
				street: source.street,
				city: source.city,
				zip: source.zip,
				geo: { lat: source.lat, lng: source.lng },
			},
		}),
		union: (source) =>
			source.kind === 'circle'
				? { kind: 'circle', area: Math.PI * source.radius * source.radius }
				: { kind: 'square', area: source.side * source.side },
	};

	const user = { id: 'u1', email: 'ada@example.com', passwordHash: 'x' };
	const sensor = {
		id: 's1',
		sensorName: 'Outdoor',
		reading: '21.5',
		description: null,
		owner: user,
		tags: ['a', 'b', 'c'],
		observers: [user, user],
		installedAt: new Date(0),
		internalNote: 'n',
	};
	const bag = {
		ids: new Set(['a', 'b', 'c']),
		scores: new Map([
			['a', 1],
			['b', 2],
		]),
		counts: { a: 1, b: 2, c: 3 },
		users: { ada: user, grace: user },
	};
	const flat = { id: 'f1', street: 'Main', city: 'Aarhus', zip: '8000', lat: 56.1, lng: 10.2 };
	const shapes = [
		{ kind: 'circle', radius: 2 },
		{ kind: 'square', side: 3 },
	];
	const dto = mapper.toDto(sensor);

	const shapesToTime = [
		['flat object', () => mapper.toDto(sensor), () => handwritten.flat(sensor)],
		['update', () => mapper.update(dto, sensor), () => handwritten.update(dto, sensor)],
		['collections', () => mapper.toBag(bag), () => handwritten.collections(bag)],
		['nested target', () => mapper.toNested(flat), () => handwritten.nested(flat)],
		[
			'union source',
			() => mapper.toShape(shapes[0]).area + mapper.toShape(shapes[1]).area,
			() => handwritten.union(shapes[0]).area + handwritten.union(shapes[1]).area,
		],
	];

	const time = (fn) => {
		const iterations = 300_000;
		let sink = 0;
		for (let i = 0; i < 30_000; i++) sink += fn() ? 1 : 0;
		const rounds = [];
		for (let round = 0; round < 7; round++) {
			const start = process.hrtime.bigint();
			for (let i = 0; i < iterations; i++) sink += fn() ? 1 : 0;
			rounds.push(Number(process.hrtime.bigint() - start) / iterations);
		}
		rounds.sort((a, b) => a - b);
		return [rounds[Math.floor(rounds.length / 2)], sink];
	};
	console.log(`Node ${process.version}, ${process.arch}; median of 7 rounds, 300,000 calls each`);
	console.log(
		`${'shape'.padEnd(16)} ${'generated'.padStart(10)} ${'handwritten'.padStart(12)}  ratio`,
	);
	for (const [label, generated, manual] of shapesToTime) {
		const [g] = time(generated);
		const [m] = time(manual);
		console.log(
			`${label.padEnd(16)} ${`${g.toFixed(0)} ns`.padStart(10)} ${`${m.toFixed(0)} ns`.padStart(12)}  ${(g / m).toFixed(2)}x`,
		);
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}
