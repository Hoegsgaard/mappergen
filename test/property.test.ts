import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'mappergen/compiler';

import ts from '@typescript/typescript6';

import { execute, fixture } from './helpers/fixture.js';

// Random source and target shapes, generated, typechecked, run and compared with a
// reference written from the documented null and undefined rules. A failure prints its
// seed; rerun with MAPPERGEN_FUZZ_SEED=<seed> to reproduce it, MAPPERGEN_FUZZ_CASES to run more.

type Scalar = 'string' | 'number' | 'boolean' | 'Date';
/** How a declared field can be empty. */
interface Emptiness {
	optional: boolean;
	null: boolean;
	undefined: boolean;
}
interface Field {
	target: string;
	source: string;
	kind: 'scalar' | 'array' | 'nested';
	scalar: Scalar;
	from: Emptiness;
	to: Emptiness;
	/** For a nested field: the child shape and the method that maps it. */
	child?: Shape;
}
interface Shape {
	id: number;
	fields: Field[];
	/** Source fields the target does not have. */
	extra: string[];
	/** Optional target fields without a source, ignored by rule. */
	ignored: string[];
}

function random(seed: number): () => number {
	let state = seed >>> 0 || 1;
	return () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) / 0x1_0000_0000;
	};
}

const EMPTINESS: Emptiness[] = [
	{ optional: false, null: false, undefined: false },
	{ optional: false, null: true, undefined: false },
	{ optional: false, null: false, undefined: true },
	{ optional: false, null: true, undefined: true },
	{ optional: true, null: false, undefined: false },
	{ optional: true, null: true, undefined: false },
	{ optional: true, null: false, undefined: true },
];
const SCALARS: Scalar[] = ['string', 'number', 'boolean', 'Date'];

/** A source value may be null, undefined or absent only when its declaration allows. */
function canBeEmpty(from: Emptiness): boolean {
	return from.optional || from.null || from.undefined;
}

/** The documented rule: a target has to have somewhere to put an empty source value. */
function fits(from: Emptiness, to: Emptiness): boolean {
	if (!canBeEmpty(from)) return true;
	return to.optional || to.null || to.undefined;
}

function declare(name: string, type: string, emptiness: Emptiness): string {
	const union = [
		type,
		...(emptiness.null ? ['null'] : []),
		...(emptiness.undefined ? ['undefined'] : []),
	];
	return `${name}${emptiness.optional ? '?' : ''}: ${union.join(' | ')}`;
}

function typeOf(field: Field, side: 'from' | 'to'): string {
	if (field.kind === 'array') return `${field.scalar}[]`;
	if (field.kind === 'nested')
		return side === 'from' ? `Row${field.child!.id}` : `Dto${field.child!.id}`;
	return field.scalar;
}

class Generator {
	private next: () => number;
	private shapes: Shape[] = [];
	private names = 0;
	constructor(seed: number) {
		this.next = random(seed);
	}
	pick<T>(items: readonly T[]): T {
		return items[Math.floor(this.next() * items.length)]!;
	}
	chance(probability: number): boolean {
		return this.next() < probability;
	}
	name(): string {
		return `f${this.names++}`;
	}

	/** A shape whose fields all fit, or with `invalid` one field that does not. */
	shape(depth: number, invalid = false): Shape {
		const shape: Shape = { id: this.shapes.length, fields: [], extra: [], ignored: [] };
		this.shapes.push(shape);
		const count = 2 + Math.floor(this.next() * 4);
		let broken = !invalid;
		for (let i = 0; i < count; i++) {
			const kind: Field['kind'] =
				depth < 1 && this.chance(0.25) ? 'nested' : this.chance(0.2) ? 'array' : 'scalar';
			const field: Field = {
				target: this.name(),
				source: '',
				kind,
				scalar: this.pick(SCALARS),
				from: this.pick(EMPTINESS),
				to: this.pick(EMPTINESS),
			};
			field.source = this.chance(0.3) ? this.name() : field.target;
			if (kind === 'nested') field.child = this.shape(depth + 1);
			if (!broken && !fits(field.from, field.to)) broken = true;
			else if (!fits(field.from, field.to)) {
				// Repair: give the target room for every empty case the source has.
				field.to = { optional: true, null: field.from.null, undefined: false };
			}
			shape.fields.push(field);
		}
		if (!broken) {
			// Force the one invalid field.
			const field = shape.fields[0]!;
			field.from = { optional: false, null: true, undefined: false };
			field.to = { optional: false, null: false, undefined: false };
		}
		if (this.chance(0.5)) shape.extra.push(this.name());
		if (this.chance(0.3)) shape.ignored.push(this.name());
		return shape;
	}

	declarations(shape: Shape): string {
		const sourceFields = [
			...shape.fields.map((f) => declare(f.source, typeOf(f, 'from'), f.from)),
			...shape.extra.map((name) => `${name}: string`),
		];
		const targetFields = [
			...shape.fields.map((f) => declare(f.target, typeOf(f, 'to'), f.to)),
			...shape.ignored.map((name) => `${name}?: string`),
		];
		return `export interface Row${shape.id} { ${sourceFields.join('; ')} }
export interface Dto${shape.id} { ${targetFields.join('; ')} }`;
	}

	method(shape: Shape): string {
		const rules = [
			...shape.fields
				.filter((f) => f.source !== f.target)
				.map((f) => `@map ${f.target} = ${f.source}`),
			...shape.ignored.map((name) => `@ignore ${name}`),
		];
		const doc = rules.length ? `/** ${rules.join(' ')} */\n  ` : '';
		return `${doc}abstract m${shape.id}(source: Row${shape.id}): Dto${shape.id};`;
	}

	/** A source value and what the documented rules say the target holds for it. */
	value(shape: Shape): { source: Record<string, unknown>; expected: Record<string, unknown> } {
		const source: Record<string, unknown> = {};
		const expected: Record<string, unknown> = {};
		for (const field of shape.fields) {
			const choices: ('value' | 'null' | 'undefined' | 'absent')[] = ['value'];
			if (field.from.null) choices.push('null');
			if (field.from.undefined) choices.push('undefined');
			if (field.from.optional) choices.push('absent');
			const choice = this.pick(choices);
			if (choice === 'value') {
				if (field.kind === 'nested') {
					const child = this.value(field.child!);
					source[field.source] = child.source;
					expected[field.target] = child.expected;
				} else {
					const scalar = this.scalar(field.scalar);
					const value = field.kind === 'array' ? [scalar, this.scalar(field.scalar)] : scalar;
					source[field.source] = value;
					expected[field.target] = field.kind === 'array' ? [...(value as unknown[])] : value;
				}
				continue;
			}
			if (choice === 'null') source[field.source] = null;
			else if (choice === 'undefined') source[field.source] = undefined;
			const { to } = field;
			// An empty value passes through when the target takes it; a null the target lacks
			// becomes undefined and the other way round; an optional target is left out for
			// undefined and absence, and for null unless it allows null.
			if (choice === 'null') {
				if (to.null) expected[field.target] = null;
				else if (!to.optional) expected[field.target] = undefined;
			} else if (to.optional) {
				// omitted
			} else if (to.undefined) expected[field.target] = undefined;
			else expected[field.target] = null;
		}
		for (const name of shape.extra) source[name] = 'extra';
		return { source, expected };
	}

	scalar(scalar: Scalar): unknown {
		switch (scalar) {
			case 'string':
				return this.pick(['', 'a', 'Ada', ' ']);
			case 'number':
				return this.pick([0, 1, -2.5, 1e9]);
			case 'boolean':
				return this.pick([false, true]);
			case 'Date':
				return new Date(Math.floor(this.next() * 1e12));
		}
	}

	all(): Shape[] {
		return this.shapes;
	}
}

const seed = Number(process.env['MAPPERGEN_FUZZ_SEED'] ?? 20261220);
const rounds = Number(process.env['MAPPERGEN_FUZZ_CASES'] ?? 3);

for (let round = 0; round < rounds; round++) {
	for (const exactOptionalPropertyTypes of [false, true]) {
		test(`random shapes map as the null rules say (seed ${seed + round}, exactOptionalPropertyTypes ${exactOptionalPropertyTypes})`, async (t) => {
			// Arrange
			const g = new Generator(seed + round);
			const methods = Array.from({ length: 12 }, () => g.shape(0));
			const shapes = g.all();
			const f = fixture(
				t,
				`${shapes.map((shape) => g.declarations(shape)).join('\n')}
/** @mapper */
export abstract class Mapper {
  ${shapes.map((shape) => g.method(shape)).join('\n  ')}
}`,
				{ exactOptionalPropertyTypes },
			);

			// Act
			const mapper = await execute(f);

			// Assert
			for (const shape of methods) {
				for (let i = 0; i < 5; i++) {
					const { source, expected } = g.value(shape);
					const actual = mapper[`m${shape.id}`](source);
					const declared = [shape, ...shape.fields.flatMap((f) => (f.child ? [f.child] : []))]
						.map((s) => `${g.declarations(s)}\n${g.method(s)}`)
						.join('\n');
					assert.deepEqual(
						actual,
						expected,
						`seed ${seed + round}, method m${shape.id}, source ${JSON.stringify(source)}\n${declared}`,
					);
					for (const field of shape.fields)
						if (field.kind === 'array' && Array.isArray(source[field.source]))
							assert.notEqual(actual[field.target], source[field.source], 'arrays are copied');
				}
			}
		});
	}

	test(`random shapes with one field that does not fit are rejected on that field (seed ${seed + round})`, (t) => {
		// Arrange
		const g = new Generator(seed + round + 1000);
		const methods = Array.from({ length: 8 }, () => g.shape(0, true));
		const f = fixture(
			t,
			`${g
				.all()
				.map((shape) => g.declarations(shape))
				.join('\n')}
/** @mapper */
export abstract class Mapper {
  ${g
		.all()
		.map((shape) => g.method(shape))
		.join('\n  ')}
}`,
		);

		// Act
		let message = '';
		try {
			generate(ts, f.project);
		} catch (error) {
			message = String(error);
		}

		// Assert
		for (const shape of methods) {
			const broken = shape.fields.find((field) => !fits(field.from, field.to))!;
			assert.match(
				message,
				new RegExp(
					`Field '${broken.target}'.*(make the target optional or allow null or undefined|nowhere)`,
				),
				`seed ${seed + round + 1000}, method m${shape.id}: ${message}`,
			);
		}
	});
}
