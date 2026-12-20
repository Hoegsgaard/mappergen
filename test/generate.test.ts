import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generate } from 'mappergen/compiler';

import ts from '@typescript/typescript6';

import { execute, executeFile, fixture, mappers } from './helpers/fixture.js';

test('generates executable methods; maps inherited fields and converters; excludes internal fields', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`
interface Base { id: string }
interface Row extends Base { sensorName: string; reading: string; description: string | null; secret: string }
interface Dto extends Base { name: string; reading: number; description?: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = sensorName
   * @map reading = number(reading)
   * @map description = optional(description)
   */
  abstract toDto(source: Row): Dto;
  protected number(value: string): number { return Number(value); }
  protected optional(value: string | null): string | undefined { return value ?? undefined; }
}
`,
	);

	const source = {
		id: '1',
		sensorName: 'outdoor',
		reading: '12.50',
		description: null,
		secret: 'hidden',
	};

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto(source);

	// Assert
	assert.deepEqual(result, { id: '1', name: 'outdoor', reading: 12.5 });
});

for (const { name, signature, expected } of [
	{
		name: 'rejects a target field without a source',
		signature: 'abstract toDto(source: { id: string }): { id: string; required: number };',
		expected: /Unmapped target 'required'/,
	},
	{
		name: 'rejects incompatible types even when field names match',
		signature: 'abstract toDto(source: { id: number }): { id: string };',
		expected: /Field 'id': nothing maps number to string/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper { ${signature} }`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('rejects implicitly copied nested objects even when structurally assignable', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { user: { id: string; secret: string } }): { user: { id: string } };
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /nothing maps/);
});

for (const { name, converter, expected } of [
	{
		name: 'rejects a converter that cannot accept the source type',
		converter: 'protected convert(value: boolean): number { return Number(value); }',
		expected: /cannot accept field/,
	},
	{
		name: 'rejects a converter that cannot produce the target type',
		converter: 'protected convert(value: string): string { return value; }',
		expected: /cannot produce target/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  /** @map reading = convert(reading) */
  abstract toDto(source: { reading: string }): { reading: number };
  ${converter}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('preserves absent optional properties with exactOptionalPropertyTypes', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { id: string; note?: string }): { id: string; note?: string };
}`,
		{ exactOptionalPropertyTypes: true },
	);

	// Act
	const mapper = await execute(f);

	const absent = mapper.toDto({ id: '1' });
	const present = mapper.toDto({ id: '1', note: 'hello' });

	// Assert
	assert.deepEqual(absent, { id: '1' });
	assert.deepEqual(present, { id: '1', note: 'hello' });
});

test('rejects unresolved imported types instead of generating from any', (t) => {
	// Arrange
	const f = fixture(
		t,
		`import type { Missing } from './missing.js';
/** @mapper */
export abstract class Mapper { abstract toDto(source: Missing): { id: string }; }`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /Source must be a concrete object shape/);
});

test('compiler diagnostics block output when a handwritten converter is invalid', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /** @map reading = convert(reading) */
  abstract toDto(source: { reading: string }): { reading: number };
  protected convert(value: string): number { return value; }
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /not assignable to type 'number'/);
	assert.deepEqual(readdirSync(f.dir).sort(), ['Mapper.ts', 'package.json', 'tsconfig.json']);
});

test('does not overwrite handwritten files', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper { abstract toDto(source: { id: string }): { id: string }; }`,
	);
	const original = readFileSync(f.source, 'utf8');
	const unrelated = join(f.dir, 'unrelated.ts');
	writeFileSync(unrelated, '// handwritten\n');

	// Act
	generate(ts, f.project);

	// Assert
	assert.equal(readFileSync(f.source, 'utf8'), original);
	assert.equal(readFileSync(unrelated, 'utf8'), '// handwritten\n');
	assert.deepEqual(readdirSync(f.dir).sort(), [
		'Mapper.ts',
		'package.json',
		'tsconfig.json',
		'unrelated.ts',
	]);
});

test('whitespace around = and inside the call parentheses is free', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /**
   * @map name=sensorName
   * @map reading   =   toNumber( reading )
   */
  abstract toDto(source: { sensorName: string; reading: string }): { name: string; reading: number };
  protected toNumber(value: string): number { return Number(value); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ sensorName: 'outdoor', reading: '2' }), {
		name: 'outdoor',
		reading: 2,
	});
});

test('rejects malformed rules and misspelled field references', (t) => {
	// Arrange
	const f = fixture(t, '');
	for (const [annotation, expected] of [
		['name sensorName', /Expected @map target = source/],
		['name =', /Expected @map target = source/],
		['= sensorName', /Expected @map target = source/],
		['name = toNumber(', /Expected @map target = source/],
		['name = a.b.c(sensorName)', /Expected @map target = source/],
		['target=name source=sensorName', /Expected @map target = source/],
		['Name = sensorName', /Unknown target field 'Name'/],
		['name = sensorNAME', /Source path 'sensorNAME' is missing: .* has no field 'sensorNAME'/],
	] as const) {
		writeFileSync(
			f.source,
			`/** @mapper */
export abstract class Mapper {
  /** @map ${annotation} */
  abstract toDto(source: { sensorName: string }): { name: string };
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected, annotation);
		assert.deepEqual(readdirSync(f.dir).sort(), ['Mapper.ts', 'package.json', 'tsconfig.json']);
	}
});

for (const { name, annotation, converter, expected } of [
	{
		name: 'missing converter method',
		annotation: '@map value = missing(value)',
		converter: '',
		expected: /'missing' is not a method on Mapper/,
	},
	{
		name: 'private converter method',
		annotation: '@map value = convert(value)',
		converter: 'private convert(value: string): number { return Number(value); }',
		expected: /public or protected instance method/,
	},
	{
		name: 'static converter method',
		annotation: '@map value = convert(value)',
		converter: 'static convert(value: string): number { return Number(value); }',
		expected: /instance method/,
	},
	{
		name: 'duplicate mapping rule',
		annotation: '@map value = input\n   * @map value = input',
		converter: '',
		expected: /Duplicate rule for 'value'/,
	},
	{
		name: 'generic converter method',
		annotation: '@map value = convert(value)',
		converter: 'protected convert<T>(value: T): number { return Number(value); }',
		expected: /without type parameters/,
	},
	{
		name: 'malformed converter rule',
		annotation: '@map value = convert(',
		converter: '',
		expected: /Expected @map target = source/,
	},
]) {
	test(`rejects ${name} with an actionable diagnostic`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  /** ${annotation} */
  abstract toDto(source: { input: string; value: string }): { value: number };
  ${converter}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('explicit converters map nested objects and arrays without exposing internal fields', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`
interface UserRow { id: string; secret: string }
interface UserDto { id: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map user = toUser(user)
   * @map users = toUsers(users)
   */
  abstract toDto(source: { user: UserRow; users: UserRow[] }): { user: UserDto; users: UserDto[] };
  protected toUser(user: UserRow): UserDto { return { id: user.id }; }
  protected toUsers(users: UserRow[]): UserDto[] { return users.map(user => this.toUser(user)); }
}`,
	);
	const source = { user: { id: '1', secret: 'hidden' }, users: [{ id: '2', secret: 'hidden' }] };
	const original = structuredClone(source);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto(source);

	// Assert
	assert.deepEqual(result, { user: { id: '1' }, users: [{ id: '2' }] });
	assert.deepEqual(source, original);
	assert.notEqual(result.user, source.user);
	assert.notEqual(result.users, source.users);
});

test('generates multiple mapper classes and methods in the same file', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class OtherMapper {
  abstract toDto(source: { name: string; secret: string }): { name: string };
}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { id: string; secret: string }): { id: string };
  abstract toName(source: { name: string }): { name: string };
  other(source: { name: string; secret: string }): { name: string } {
    const Concrete = OtherMapper as new () => OtherMapper;
    return new Concrete().toDto(source);
  }
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ id: '1', secret: 'hidden' });
	const name = mapper.toName({ name: 'Ada' });
	const other = mapper.other({ name: 'Grace', secret: 'hidden' });

	// Assert
	assert.deepEqual(result, { id: '1' });
	assert.deepEqual(name, { name: 'Ada' });
	assert.deepEqual(other, { name: 'Grace' });
});

test('reports imported model dependencies and produces stable output across repeated generation', (t) => {
	// Arrange
	const f = fixture(
		t,
		`import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper { abstract toDto(source: Row): Dto; }`,
	);
	const model = join(f.dir, 'models.ts');
	writeFileSync(model, 'export interface Row { id: string }\nexport interface Dto { id: string }');
	let dependencies: readonly string[] = [];

	// Act
	const first = generate(ts, f.project, {
		onDependencies(files) {
			dependencies = files;
		},
	});
	const second = generate(ts, f.project);

	// Assert
	assert.deepEqual(first, second);
	assert.ok(dependencies.map((file) => resolve(file)).includes(model));
	assert.ok(dependencies.map((file) => resolve(file)).includes(f.source));
	assert.deepEqual([...first.keys()], [f.source]);
});

test('rejects projects without strict null checks before generating unsafe mappings', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper { abstract toDto(source: { id: string | null }): { id: string }; }`,
		{ strict: false },
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /has strictNullChecks off/);
});

test('reports when the selected project contains no mapper classes', (t) => {
	// Arrange
	const f = fixture(t, 'export interface User { id: string }');

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /No @mapper classes found/);
});

for (const { name, source, target, expected } of [
	{
		name: 'a Set cannot become an array on its own',
		source: '{ tags: Set<string> }',
		target: '{ tags: string[] }',
		expected: /nothing maps/,
	},
	{
		name: 'nullable sources cannot fill non-nullable targets',
		source: '{ id: string | null }',
		target: '{ id: string }',
		expected: /make the target optional or allow null or undefined/,
	},
	{
		name: 'optional sources cannot fill required targets',
		source: '{ id?: string }',
		target: '{ id: string }',
		expected: /make the target optional or allow null or undefined/,
	},
	{
		name: 'any source fields need a method declared for unknown',
		source: '{ id: any }',
		target: '{ id: string }',
		expected: /Field 'id': nothing maps any to string/,
	},
	{
		name: 'any target fields cannot bypass type safety',
		source: '{ id: string }',
		target: '{ id: any }',
		expected: /Target 'id' is any, which says nothing to map by/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper { abstract toDto(source: ${source}): ${target}; }`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('class targets run constructors and retain prototypes, private state and optional defaults', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`
class Base {
  id = '';
  protected prefix = 'User';
  label(): string { return this.prefix + ': ' + this.id; }
}
class User extends Base {
  static constructed = 0;
  note?: string = 'default';
  #secret = 'internal';
  constructor() { super(); User.constructed++; }
  get secret(): string { return this.#secret; }
}
/** @mapper */
export abstract class Mapper {
  abstract toUser(source: { id: string; note?: string; secret: string }): User;
  isUser(value: unknown): boolean { return value instanceof User && value instanceof Base; }
  constructed(): number { return User.constructed; }
}`,
		{ exactOptionalPropertyTypes: true },
	);
	const source = { id: '1', secret: 'must not overwrite internal state' };

	// Act
	const mapper = await execute(f);
	const first = mapper.toUser(source);
	const second = mapper.toUser({ ...source, note: 'provided' });

	// Assert
	assert.equal(mapper.isUser(first), true);
	assert.equal(mapper.constructed(), 2);
	assert.notEqual(first, second);
	assert.equal(first.label(), 'User: 1');
	assert.equal(first.secret, 'internal');
	assert.equal(first.note, 'default');
	assert.equal(second.note, 'provided');
	assert.deepEqual(source, { id: '1', secret: 'must not overwrite internal state' });
});

for (const { name, imported, target } of [
	{
		name: 'named import alias',
		imported: "import { User as Person } from './models.js';",
		target: 'Person',
	},
	{
		name: 'namespace import',
		imported: "import * as models from './models.js';",
		target: 'models.User',
	},
	{ name: 'default import', imported: "import Person from './models.js';", target: 'Person' },
]) {
	test(`constructs an imported class through a ${name}`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${imported}
/** @mapper */
export abstract class Mapper {
  /** @map name = label */
  abstract toUser(source: { label: string }): ${target};
  isUser(value: unknown): boolean { return value instanceof ${target}; }
}`,
		);
		writeFileSync(
			join(f.dir, 'models.ts'),
			`export class User {
  name = '';
  constructor(prefix: string = 'Hello') { this.#prefix = prefix; }
  #prefix: string;
  greeting(): string { return this.#prefix + ' ' + this.name; }
}
export default User;`,
		);

		// Act
		const mapper = await execute(f);
		const result = mapper.toUser({ label: 'Ada' });

		// Assert
		assert.equal(mapper.isUser(result), true);
		assert.equal(result.greeting(), 'Hello Ada');
	});
}

for (const { name, declaration, expected } of [
	{
		name: 'a constructor parameter that is not a field',
		declaration:
			'class User { id: string; constructor(data: { id: string }) { this.id = data.id; } }',
		expected: /Constructor parameter 'data' matches no public field/,
	},
	{
		name: 'overloaded constructors',
		declaration:
			'class User { id: string; constructor(id: string); constructor(id: number); constructor(id: string | number) { this.id = String(id); } }',
		expected: /overloaded constructors/,
	},
	{
		name: 'abstract class',
		declaration: 'abstract class User { id = ""; }',
		expected: /concrete classes/,
	},
	{
		name: 'private constructor',
		declaration: 'class User { id = ""; private constructor() {} }',
		expected: /private|constructor callable without arguments/,
	},
	{
		name: 'readonly target field outside the constructor',
		declaration: 'class User { readonly id = ""; }',
		expected: /readonly and no constructor parameter is named 'id'/,
	},
	{
		name: 'type alias to a class',
		declaration: 'class ActualUser { id = ""; } type User = ActualUser;',
		expected: /not a type alias/,
	},
]) {
	test(`rejects a class target with ${name} instead of returning a plain object`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${declaration}
/** @mapper */
export abstract class Mapper { abstract toUser(source: { id: string }): User; }`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

for (const imported of [
	"import type { User } from './models.js';",
	"import { type User } from './models.js';",
]) {
	test(`a class target behind a type-only import gets a generated value import: ${imported}`, async (t) => {
		// Arrange: erased at runtime, so the generated code imports the class itself.
		const f = fixture(
			t,
			`${imported}
/** @mapper */
export abstract class Mapper { abstract toUser(source: { id: string }): User; }`,
		);
		writeFileSync(join(f.dir, 'models.ts'), 'export class User { id = ""; }');

		// Act
		const code = generate(ts, f.project).get(f.source);
		const mapper = await execute(f);
		const models = await import(pathToFileURL(join(f.dir, 'dist', 'models.js')).href);

		// Assert
		assert.match(code ?? '', /import \{ User as __mappergenTargetUser \} from "\.\/models\.js";/);
		assert.ok(mapper.toUser({ id: '1' }) instanceof models.User);
	});
}

test('default and namespace type-only imports of a class target are imported the same way', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`import type DefaultUser from './models.js';
import type * as models from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDefault(source: { id: string }): DefaultUser;
  abstract toNamespaced(source: { id: string }): models.User;
}`,
	);
	writeFileSync(
		join(f.dir, 'models.ts'),
		'export class User { id = ""; }\nexport default class DefaultUser { id = ""; }',
	);

	// Act
	const code = generate(ts, f.project).get(f.source) ?? '';
	const mapper = await execute(f);
	const models = await import(pathToFileURL(join(f.dir, 'dist', 'models.js')).href);

	// Assert
	assert.match(code, /import __mappergenTargetDefaultUser from "\.\/models\.js";/);
	assert.match(code, /import \* as __mappergenTargetmodels from "\.\/models\.js";/);
	assert.ok(mapper.toDefault({ id: '1' }) instanceof models.default);
	assert.ok(mapper.toNamespaced({ id: '1' }) instanceof models.User);
});

test('ordinary JSDoc can document mapping methods without changing their behavior', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`
interface Row { id: string; sensorName: string; secret: string }
interface Dto { id: string; name: string }
/** @mapper */
export abstract class Mapper {
  /**
   * Converts a database row to its public DTO.
   * @param source the original row
   * @returns the public representation
   * @deprecated Use the newer API.
   * @example mapper.toDto(row)
   * @see Row
   * @remarks Only public fields are included.
   * @throws Error when conversion fails
   * @map name = sensorName
   */
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ id: '1', sensorName: 'Outdoor', secret: 'hidden' });

	// Assert
	assert.deepEqual(result, { id: '1', name: 'Outdoor' });
});

test('custom documentation tags are ignored alongside mapping rules', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /**
   * @customDocumentation owned by another tool
   * @mapping ignored because it is not a MapperGen tag
   * @map name = label
   * @map reading = toNumber(reading)
   */
  abstract toDto(source: { label: string; reading: string }): { name: string; reading: number };
  protected toNumber(value: string): number { return Number(value); }
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ label: 'Outdoor', reading: '12.5' });

	// Assert
	assert.deepEqual(result, { name: 'Outdoor', reading: 12.5 });
});

// Automatic null/undefined lifting, under both exactOptionalPropertyTypes settings.
for (const exactOptionalPropertyTypes of [false, true]) {
	const eopt = `EOPT=${exactOptionalPropertyTypes}`;
	const options = { exactOptionalPropertyTypes };

	test(`omits a nullable source for an optional target (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { remark: string | null }): { remark?: string };
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toDto({ remark: null }), {});
		assert.deepEqual(mapper.toDto({ remark: 'note' }), { remark: 'note' });
	});

	test(`fills a nullable target from an absent optional source (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toRow(source: { remark?: string }): { remark: string | null };
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toRow({}), { remark: null });
		assert.deepEqual(mapper.toRow({ remark: 'note' }), { remark: 'note' });
	});

	test(`keeps null for an optional target that allows it (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { remark: string | null | undefined }): { remark?: string | null };
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toDto({ remark: null }), { remark: null });
		assert.deepEqual(mapper.toDto({ remark: 'note' }), { remark: 'note' });
		// Without the flag this field is a plain copy, so the key is present and undefined;
		// under the flag it is omitted. Both read back as undefined.
		assert.equal(mapper.toDto({ remark: undefined }).remark, undefined);
	});

	test(`omits an explicitly undefined optional source for an optional target (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { remark?: string | undefined }): { remark?: string };
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toDto({}), {});
		assert.deepEqual(mapper.toDto({ remark: 'note' }), { remark: 'note' });
		// Without the flag the key is copied through and present; under the flag a declared
		// `undefined` is lifted into an omission. Both read back as undefined.
		assert.equal(mapper.toDto({ remark: undefined }).remark, undefined);
	});

	test(`class targets keep the constructor default when a lifted value is absent (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`export class Dto { remark?: string = 'default'; }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { remark: string | null }): Dto;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.equal(mapper.toDto({ remark: null }).remark, 'default');
		assert.equal(mapper.toDto({ remark: 'note' }).remark, 'note');
	});

	test(`rejects an optional source when the target has no room for absence (${eopt})`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { id?: string }): { id: string };
}`,
			options,
		);

		// Act & Assert
		assert.throws(
			() => generate(ts, f.project),
			/make the target optional or allow null or undefined/,
		);
	});
}

test('lifts null to undefined and undefined to null for required targets', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { out: string | null; in: string | undefined }): { out: string | undefined; in: string | null };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ out: null, in: undefined }), { out: undefined, in: null });
	assert.deepEqual(mapper.toDto({ out: 'a', in: 'b' }), { out: 'a', in: 'b' });
});

test('lifting preserves falsy values', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { n: number | null; s: string | null; b: boolean | null; g: bigint | null }): { n?: number; s?: string; b?: boolean; g?: bigint };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert: `??`, not `||` — zero, empty string and false are real values.
	assert.deepEqual(mapper.toDto({ n: 0, s: '', b: false, g: 0n }), {
		n: 0,
		s: '',
		b: false,
		g: 0n,
	});
	assert.deepEqual(mapper.toDto({ n: null, s: null, b: null, g: null }), {});
});

test('lifts a nullable Date without copying the instance', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { submittedAt: Date | null }): { submittedAt?: Date };
}`,
	);
	const submittedAt = new Date('2026-10-03T00:00:00.000Z');

	// Act
	const mapper = await execute(f);

	// Assert
	assert.equal(mapper.toDto({ submittedAt }).submittedAt, submittedAt);
	assert.deepEqual(mapper.toDto({ submittedAt: null }), {});
});

test('lifts a nullable literal union', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { state: 'on' | 'off' | null }): { state: 'on' | 'off' | undefined };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ state: null }), { state: undefined });
	assert.deepEqual(mapper.toDto({ state: 'on' }), { state: 'on' });
});

test('lifts a renamed field by reading the source name', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /** @map name = label */
  abstract toDto(source: { label: string | null }): { name?: string };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ label: null }), {});
	assert.deepEqual(mapper.toDto({ label: 'Outdoor' }), { name: 'Outdoor' });
});

test('lifts a source typed exactly null', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { remark: null }): { remark: string | undefined };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ remark: null }), { remark: undefined });
});

test('a converter that accepts the empty value decides: undefined leaves an optional target out and fills a | undefined one', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /**
   * @map remark = toUndefined(remark)
   * @map note = toUndefined(remark)
   */
  abstract toDto(source: { remark: string | null }): { remark?: string; note: string | undefined };
  protected toUndefined(value: string | null): string | undefined { return value ?? undefined; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ remark: null }), { note: undefined });
	assert.deepEqual(mapper.toDto({ remark: 'x' }), { remark: 'x', note: 'x' });
});

for (const { name, source, target, expected } of [
	{
		name: 'lifting does not weaken payload type checking',
		source: '{ id: number | null }',
		target: '{ id: string | undefined }',
		expected: /nothing maps number \| null to string \| undefined/,
	},
	{
		name: 'a nullable array cannot fill a required array target',
		source: '{ items: string[] | null }',
		target: '{ items: string[] }',
		expected: /make the target optional or allow null or undefined/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper { abstract toDto(source: ${source}): ${target}; }`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

// Nested object mapping by another abstract mapping method.
const NESTED = `interface UserModel { id: string; firstName: string; secret: string }
interface UserDto { id: string; firstName: string }`;

for (const exactOptionalPropertyTypes of [false, true]) {
	const eopt = `EOPT=${exactOptionalPropertyTypes}`;
	const options = { exactOptionalPropertyTypes };
	const user = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

	test(`delegates a nullable nested field to an optional target (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { id: string; assignee: UserModel | null }): { id: string; assignee?: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toOutput({ id: 'e1', assignee: null }), { id: 'e1' });
		assert.deepEqual(mapper.toOutput({ id: 'e1', assignee: user }), {
			id: 'e1',
			assignee: { id: 'u1', firstName: 'Ada' },
		});
	});

	test(`delegates a nullable nested field to a required undefined target (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel | null }): { assignee: UserDto | undefined };
  abstract toAssignee(source: UserModel): UserDto;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toOutput({ assignee: null }), { assignee: undefined });
		assert.deepEqual(mapper.toOutput({ assignee: user }), {
			assignee: { id: 'u1', firstName: 'Ada' },
		});
	});

	test(`delegates a nullable nested field to a nullable target (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel | null }): { assignee: UserDto | null };
  abstract toAssignee(source: UserModel): UserDto;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toOutput({ assignee: null }), { assignee: null });
		assert.deepEqual(mapper.toOutput({ assignee: user }), {
			assignee: { id: 'u1', firstName: 'Ada' },
		});
	});

	test(`delegates an optional nested source field (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee?: UserModel }): { assignee?: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toOutput({}), {});
		assert.deepEqual(mapper.toOutput({ assignee: user }), {
			assignee: { id: 'u1', firstName: 'Ada' },
		});
	});

	test(`class targets keep the constructor default when a delegated value is null (${eopt})`, async (t) => {
		// Arrange
		const f = fixture(
			t,
			`${NESTED}
export class Nested { id!: string; firstName!: string }
export class Out { assignee?: Nested = undefined; }
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel | null }): Out;
  abstract toAssignee(source: UserModel): Nested;
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.equal(mapper.toOutput({ assignee: null }).assignee, undefined);
		assert.deepEqual(
			{ ...mapper.toOutput({ assignee: user }).assignee },
			{
				id: 'u1',
				firstName: 'Ada',
			},
		);
	});

	test(`bridges an optional source around a converter that cannot take undefined (${eopt})`, async (t) => {
		// Arrange: without the flag the symbol type keeps `| undefined`; with it the
		// read type has to be reconstructed, or the converter would receive undefined.
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  /** @map note = upper(note) */
  abstract toDto(source: { note?: string }): { note?: string };
  protected upper(value: string): string { return value.toUpperCase(); }
}`,
			options,
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toDto({ note: 'a' }), { note: 'A' });
		assert.deepEqual(mapper.toDto({}), {});
	});
}

test('a nested mapping still requires a source for every nested target field', (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel | null }): { assignee?: { id: string; email: string } };
  abstract toAssignee(source: UserModel): { id: string; email: string };
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /Unmapped target 'email'/);
});

test('a nested mapping produces a new nested object rather than sharing the source', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
	);
	const assignee = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

	// Act
	const mapper = await execute(f);
	const result = mapper.toOutput({ assignee });

	// Assert
	assert.deepEqual(result, { assignee: { id: 'u1', firstName: 'Ada' } });
	assert.notEqual(result.assignee, assignee);
});

test('a mapping method may be declared before its caller', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toAssignee(source: UserModel): UserDto;
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toOutput({ assignee: { id: 'u1', firstName: 'Ada', secret: 'x' } }), {
		assignee: { id: 'u1', firstName: 'Ada' },
	});
});

test('a renamed field can be mapped by a method, and one method can serve several fields', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /**
   * @map owner = toUser(assignee)
   * @map reviewer = toUser(reviewer)
   */
  abstract toOutput(source: { assignee: UserModel; reviewer: UserModel }): { owner: UserDto; reviewer: UserDto };
  abstract toUser(source: UserModel): UserDto;
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toOutput({
		assignee: { id: 'u1', firstName: 'Ada', secret: 'x' },
		reviewer: { id: 'u2', firstName: 'Grace', secret: 'y' },
	});

	// Assert
	assert.deepEqual(result, {
		owner: { id: 'u1', firstName: 'Ada' },
		reviewer: { id: 'u2', firstName: 'Grace' },
	});
});

test('a mapping method can call itself for recursive structures', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Node { id: string; parent: Node | null }
interface NodeDto { id: string; parent?: NodeDto }
/** @mapper */
export abstract class Mapper {
  /** @map parent = toNode(parent) */
  abstract toNode(source: Node): NodeDto;
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toNode({ id: 'child', parent: { id: 'root', parent: null } });

	// Assert
	assert.deepEqual(result, { id: 'child', parent: { id: 'root' } });
});

test('two mapping methods can call each other', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface A { id: string; b: B | null }
interface B { name: string; a: A | null }
interface ADto { id: string; b?: BDto }
interface BDto { name: string; a?: ADto }
/** @mapper */
export abstract class Mapper {
  /** @map b = toB(b) */
  abstract toA(source: A): ADto;
  /** @map a = toA(a) */
  abstract toB(source: B): BDto;
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toA({ id: '1', b: { name: 'x', a: null } });

	// Assert
	assert.deepEqual(result, { id: '1', b: { name: 'x' } });
});

test('a handwritten converter can map an array through a generated mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUsers(users) */
  abstract toOutput(source: { users: UserModel[] }): { users: UserDto[] };
  abstract toUser(source: UserModel): UserDto;
  protected toUsers(users: UserModel[]): UserDto[] { return users.map((user) => this.toUser(user)); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toOutput({ users: [{ id: 'u1', firstName: 'Ada', secret: 'x' }] }), {
		users: [{ id: 'u1', firstName: 'Ada' }],
	});
});

test('an overloaded converter still resolves to its implementation', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /** @map reading = convert(reading) */
  abstract toDto(source: { reading: string }): { reading: number };
  protected convert(value: string): number;
  protected convert(value: number): number;
  protected convert(value: string | number): number { return Number(value); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ reading: '12.5' }), { reading: 12.5 });
});

for (const { name, contract, expected } of [
	{
		name: 'rejects the removed @delegate tag with a migration hint',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @delegate assignee toAssignee */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /@delegate was replaced by @map: write @map target = mappingMethod\(source\)/,
	},
	{
		name: 'rejects the removed @convert tag with a migration hint',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @convert assignee other */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  protected other(value: UserModel): UserDto { return { id: value.id, firstName: value.firstName }; }
}`,
		expected: /@convert was replaced by @map: write @map target = converter\(source\)/,
	},
	{
		name: 'rejects a rule naming a method that does not exist',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = missing(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
}`,
		expected: /'missing' is not a method on Mapper/,
	},
	{
		name: 'rejects an unqualified rule naming a method on another mapper',
		contract: `${NESTED}
/** @mapper */
export abstract class Other {
  abstract toAssignee(source: UserModel): UserDto;
}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
}`,
		expected: /'toAssignee' is not a method on Mapper/,
	},
	{
		name: 'rejects a protected mapping method',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  protected abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /Mapping method 'toAssignee' must be public/,
	},
	{
		name: 'rejects a mapping method that cannot accept the field',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: { other: string } }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /Mapping method 'toAssignee' cannot accept field 'assignee'/,
	},
	{
		name: 'rejects a mapping method that cannot produce the target',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: { other: string } };
  abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /Mapping method 'toAssignee' cannot produce target 'assignee'/,
	},
	{
		name: 'rejects a nullable nested field when the target has no room for absence',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map assignee = toAssignee(assignee) */
  abstract toOutput(source: { assignee: UserModel | null }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /'toAssignee' cannot receive UserModel \| null; make the target optional/,
	},
	{
		name: 'rejects an array field mapped by a method that fits neither the array nor its elements',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUser(users) */
  abstract toOutput(source: { users: UserModel[] }): { users: UserDto[] };
  abstract toUser(source: { other: string }): UserDto;
}`,
		expected:
			/Mapping method 'toUser' cannot accept field 'users' \(UserModel\[\]\) or its elements \(UserModel\)/,
	},
	{
		name: 'rejects two rules for one field',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /**
   * @map assignee = toAssignee(assignee)
   * @map assignee = other(assignee)
   */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
  protected other(value: UserModel): UserDto { return { id: value.id, firstName: value.firstName }; }
}`,
		expected: /Duplicate rule for 'assignee'/,
	},
	{
		name: 'rejects the whole result as the target of an object mapping method',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = assignee(.) */
  abstract toOutput(source: { assignee: UserModel }): { assignee: UserDto };
  abstract toAssignee(source: UserModel): UserDto;
}`,
		expected: /'\.' as the target takes a source path to flatten, as @map \. = user/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(t, contract);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

// Calling a mapping method on another mapper, qualified as Mapper.method.
// The generator only typechecks transformed modules, so anything a consumer's own tsc
// reports about the sources they wrote — an unused import, say — needs its own program.
function handwrittenErrors(f: { dir: string; project: string }): string[] {
	const parsed = ts.parseJsonConfigFileContent(
		ts.readConfigFile(f.project, ts.sys.readFile).config,
		ts.sys,
		f.dir,
	);
	const program = ts.createProgram(parsed.fileNames, parsed.options);
	return ts
		.getPreEmitDiagnostics(program)
		.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}

const USER_MAPPER = `export interface UserModel { id: string; firstName: string; secret: string }
export class UserPublicModel { id!: string; firstName!: string }
/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: UserModel): UserPublicModel;
}`;

test('calls a mapper in another file that stays usable on its own', async (t) => {
	// Arrange: the mapper is imported and used in code, so nothing is injected.
	const f = mappers(
		t,
		{
			'User.ts': USER_MAPPER,
			'Sensor.ts': `import { getMapper } from 'mappergen';
import { UserMapping, type UserModel, UserPublicModel } from './User.js';
export class SensorDto { id!: string; owner?: UserPublicModel }
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { id: string; owner: UserModel | null }): SensorDto;
}
export const sensors = getMapper(SensorMapping);
export const users = getMapper(UserMapping);
export { UserPublicModel };`,
		},
		{ noUnusedLocals: true },
	);
	const owner = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

	// Act
	const module = await executeFile(f, 'Sensor.js');

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	const nested = module.sensors.toDto({ id: 's1', owner });
	assert.equal(nested.id, 's1');
	assert.ok(nested.owner instanceof module.UserPublicModel);
	assert.deepEqual({ ...nested.owner }, { id: 'u1', firstName: 'Ada' });
	assert.deepEqual(
		{ ...module.sensors.toDto({ id: 's1', owner: null }) },
		{
			id: 's1',
			owner: undefined,
		},
	);
	assert.deepEqual({ ...module.users.toUser(owner) }, { id: 'u1', firstName: 'Ada' });
});

test('calls another mapper declared in the same file', async (t) => {
	// Arrange
	const f = mappers(t, {
		'Mapper.ts': `import { getMapper } from 'mappergen';
${USER_MAPPER}
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}
export const sensors = getMapper(SensorMapping);`,
	});

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const result = module.sensors.toDto({
		owner: { id: 'u1', firstName: 'Ada', secret: 'hidden' },
	});

	// Assert
	assert.deepEqual({ ...result.owner }, { id: 'u1', firstName: 'Ada' });
});

test('a qualifier naming the mapper itself resolves to this', async (t) => {
	// Arrange
	const f = mappers(t, {
		'Mapper.ts': `import { getMapper } from 'mappergen';
interface Node { id: string; parent: Node | null }
interface NodeDto { id: string; parent?: NodeDto }
/** @mapper */
export abstract class Mapper {
  /** @map parent = Mapper.toNode(parent) */
  abstract toNode(source: Node): NodeDto;
}
export const mapper = getMapper(Mapper);`,
	});

	// Act
	const module = await executeFile(f, 'Mapper.js');

	// Assert
	assert.deepEqual(module.mapper.toNode({ id: 'child', parent: { id: 'root', parent: null } }), {
		id: 'child',
		parent: { id: 'root' },
	});
});

test('a call into another mapper still requires a source for every nested target field', (t) => {
	// Arrange
	const f = mappers(t, {
		'User.ts': `export interface UserModel { id: string; firstName: string }
export class UserPublicModel { id!: string; firstName!: string; email!: string }
/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: UserModel): UserPublicModel;
}`,
		'Sensor.ts': `import { UserMapping, type UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
	});

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /Unmapped target 'email'/);
});

for (const { name, files, expected } of [
	{
		name: 'rejects a qualifier that is not a mapper',
		files: {
			'Mapper.ts': `class Helper { static x = 1 }
/** @mapper */
export abstract class Mapper {
  /** @map owner = Helper.toUser(owner) */
  abstract toDto(source: { owner: { id: string } }): { owner: { id: string } };
}`,
		},
		expected: /'Helper' must be a @mapper class in scope/,
	},
	{
		name: 'rejects an unknown qualifier',
		files: {
			'Mapper.ts': `/** @mapper */
export abstract class Mapper {
  /** @map owner = Missing.toUser(owner) */
  abstract toDto(source: { owner: { id: string } }): { owner: { id: string } };
}`,
		},
		expected: /'Missing' must be a @mapper class in scope or in the mapping project/,
	},
	{
		name: 'rejects a mapper name that two files in the project share',
		files: {
			'First.ts': `/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: { id: string }): { id: string };
}`,
			'Second.ts': `/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: { id: string }): { id: string };
}`,
			'Sensor.ts': `/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: { id: string } }): { owner: { id: string } };
}`,
		},
		expected: /'UserMapping' names more than one @mapper class in the project/,
	},
	{
		name: 'rejects a mapper outside the mapping project',
		files: {
			'lib/User.ts': USER_MAPPER,
			'Sensor.ts': `import { UserMapping, type UserModel, UserPublicModel } from './lib/User.js';
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
		},
		expected: /'UserMapping' is not part of the mapping project, so it is never generated/,
	},
	{
		name: 'rejects a method missing from the named mapper',
		files: {
			'Mapper.ts': `${USER_MAPPER}
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.missing(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
		},
		expected: /'UserMapping.missing' is not a method on 'UserMapping'/,
	},
	{
		name: 'rejects a method name with too many qualifiers',
		files: {
			'Mapper.ts': `${USER_MAPPER}
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = a.b.c(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
		},
		expected: /Expected @map target = source/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = mappers(t, files);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

const OWNER = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

test('a named mapper needs no import, so the handwritten source survives noUnusedLocals', async (t) => {
	// Arrange: only the models are imported; the mapper is named by the rule alone.
	const f = mappers(
		t,
		{
			'User.ts': USER_MAPPER,
			'Sensor.ts': `import { getMapper } from 'mappergen';
import type { UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  /**
   * @map owner = UserMapping.toUser(owner)
   * @map reviewer = UserMapping.toUser(reviewer)
   */
  abstract toDto(source: { owner: UserModel; reviewer: UserModel }): { owner: UserPublicModel; reviewer: UserPublicModel };
}
export const sensors = getMapper(SensorMapping);`,
		},
		{ noUnusedLocals: true },
	);

	// Act: two fields share one mapper, so the file receives a single import of it.
	const module = await executeFile(f, 'Sensor.js');

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	const result = module.sensors.toDto({ owner: OWNER, reviewer: OWNER });
	assert.deepEqual({ ...result.owner }, { id: 'u1', firstName: 'Ada' });
	assert.deepEqual({ ...result.reviewer }, { id: 'u1', firstName: 'Ada' });
});

test('a type-only import of the named mapper is enough', async (t) => {
	// Arrange: erased at runtime, so the generated code must import the mapper itself.
	const f = mappers(
		t,
		{
			'User.ts': USER_MAPPER,
			'Sensor.ts': `import { getMapper } from 'mappergen';
import type { UserMapping, UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}
export const sensors = getMapper(SensorMapping);
export type Contract = UserMapping;`,
		},
		{ noUnusedLocals: true },
	);

	// Act
	const module = await executeFile(f, 'Sensor.js');

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	assert.deepEqual(
		{ ...module.sensors.toDto({ owner: OWNER }).owner },
		{ id: 'u1', firstName: 'Ada' },
	);
});

test('two mappers sharing a class name are called separately', async (t) => {
	// Arrange: identical shapes, so only the instance proves which mapper ran.
	const f = mappers(
		t,
		{
			'a/User.ts': `export class AlphaUser { id!: string }
/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: { id: string }): AlphaUser;
}`,
			'b/User.ts': `export class BetaUser { id!: string }
/** @mapper */
export abstract class UserMapping {
  abstract toUser(source: { id: string }): BetaUser;
}`,
			'Sensor.ts': `import { getMapper } from 'mappergen';
import type { UserMapping as Alpha, AlphaUser } from './a/User.js';
import type { UserMapping as Beta, BetaUser } from './b/User.js';
/** @mapper */
export abstract class SensorMapping {
  /**
   * @map owner = Alpha.toUser(owner)
   * @map reviewer = Beta.toUser(reviewer)
   */
  abstract toDto(source: { owner: { id: string }; reviewer: { id: string } }): { owner: AlphaUser; reviewer: BetaUser };
}
export const sensors = getMapper(SensorMapping);`,
		},
		{},
		['**/*.ts'],
	);

	// Act
	const module = await executeFile(f, 'Sensor.js');
	const alpha = await import(pathToFileURL(join(f.dir, 'dist/a/User.js')).href);
	const beta = await import(pathToFileURL(join(f.dir, 'dist/b/User.js')).href);
	const result = module.sensors.toDto({ owner: { id: 'u1' }, reviewer: { id: 'u2' } });

	// Assert
	assert.ok(result.owner instanceof alpha.AlphaUser);
	assert.ok(result.reviewer instanceof beta.BetaUser);
});

test('a renamed type-only import is called under the name the mapper exports', async (t) => {
	// Arrange
	const f = mappers(
		t,
		{
			'User.ts': USER_MAPPER,
			'Sensor.ts': `import { getMapper } from 'mappergen';
import type { UserMapping as Users, UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = Users.toUser(owner) */
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}
export const sensors = getMapper(SensorMapping);
export type Contract = Users;`,
		},
		{ noUnusedLocals: true },
	);

	// Act
	const module = await executeFile(f, 'Sensor.js');

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	assert.deepEqual(
		{ ...module.sensors.toDto({ owner: OWNER }).owner },
		{ id: 'u1', firstName: 'Ada' },
	);
});

test('a named mapper is reached from a file that imports nothing from it', async (t) => {
	// Arrange: no shared import to borrow a specifier from, including across directories.
	const f = mappers(
		t,
		{
			'User.ts': USER_MAPPER,
			'Sensor.ts': `import { getMapper } from 'mappergen';
/** @mapper */
export abstract class SensorMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: { id: string; firstName: string; secret: string } }): { owner: { id: string; firstName: string } };
}
export const sensors = getMapper(SensorMapping);`,
			'nested/Deep.ts': `import { getMapper } from 'mappergen';
/** @mapper */
export abstract class DeepMapping {
  /** @map owner = UserMapping.toUser(owner) */
  abstract toDto(source: { owner: { id: string; firstName: string; secret: string } }): { owner: { id: string; firstName: string } };
}
export const deep = getMapper(DeepMapping);`,
		},
		{ noUnusedLocals: true },
		['**/*.ts'],
	);

	// Act
	const sameDirectory = await executeFile(f, 'Sensor.js');
	const subdirectory = await import(pathToFileURL(join(f.dir, 'dist/nested/Deep.js')).href);

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	assert.deepEqual(
		{ ...sameDirectory.sensors.toDto({ owner: OWNER }).owner },
		{
			id: 'u1',
			firstName: 'Ada',
		},
	);
	assert.deepEqual(
		{ ...subdirectory.deep.toDto({ owner: OWNER }).owner },
		{
			id: 'u1',
			firstName: 'Ada',
		},
	);
});

// Array mapping: copied for scalar elements, delegated for objects.

test('copies an array field of scalars without a converter, defensively', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: string[] }): { items: string[] };
}`,
	);
	const items = ['a', 'b'];

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ items });

	// Assert
	assert.deepEqual(result, { items: ['a', 'b'] });
	assert.notEqual(result.items, items);
});

test('copies a nested array field at every level', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { rows: number[][] }): { rows: number[][] };
}`,
	);
	const inner = [1, 2];
	const rows = [inner];

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ rows });

	// Assert
	assert.deepEqual(result, { rows: [[1, 2]] });
	assert.notEqual(result.rows, rows);
	assert.notEqual(result.rows[0], inner);
});

test('copies a readonly array into a mutable target and back', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: readonly string[] }): { items: string[] };
  abstract toReadonly(source: { items: string[] }): { items: readonly string[] };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ items: ['a'] }), { items: ['a'] });
	assert.deepEqual(mapper.toReadonly({ items: ['a'] }), { items: ['a'] });
});

test('copies an array of dates without cloning the instances', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { stamps: Date[] }): { stamps: Date[] };
}`,
	);
	const stamp = new Date('2020-01-02T03:04:05.000Z');

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ stamps: [stamp] });

	// Assert
	assert.equal(result.stamps[0], stamp);
});

test('bridges element null to undefined while copying', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: (string | null)[] }): { items: (string | undefined)[] };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ items: ['a', null] }), { items: ['a', undefined] });
});

test('copies elements that already allow null', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: (string | null)[] }): { items: (string | null)[] };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ items: ['a', null] }), { items: ['a', null] });
});

test('omits an optional array target when the source array is null', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: string[] | null }): { items?: string[] };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ items: ['a'] }), { items: ['a'] });
	assert.deepEqual(Object.hasOwn(mapper.toDto({ items: null }), 'items'), false);
});

test('lifts a null array to an undefined target', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: string[] | null }): { items: string[] | undefined };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ items: null }), { items: undefined });
});

for (const exactOptionalPropertyTypes of [false, true]) {
	test(`guards an optional array field on its value, not its presence (EOPT=${exactOptionalPropertyTypes})`, async (t) => {
		// Arrange: with exactOptionalPropertyTypes off, a caller can still pass an
		// explicit undefined, so a spread of the raw value would crash.
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items?: string[] }): { items?: string[] };
}`,
			{ exactOptionalPropertyTypes },
		);

		// Act
		const mapper = await execute(f);

		// Assert
		assert.deepEqual(mapper.toDto({ items: ['a'] }), { items: ['a'] });
		assert.deepEqual(Object.hasOwn(mapper.toDto({}), 'items'), false);
		assert.deepEqual(Object.hasOwn(mapper.toDto({ items: undefined }), 'items'), false);
	});
}

test('maps an array field element-wise with an element mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUser(users) */
  abstract toOutput(source: { users: UserModel[] }): { users: UserDto[] };
  abstract toUser(source: UserModel): UserDto;
}`,
	);
	const user = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

	// Act
	const mapper = await execute(f);
	const result = mapper.toOutput({ users: [user] });

	// Assert
	assert.deepEqual(result, { users: [{ id: 'u1', firstName: 'Ada' }] });
	assert.notEqual(result.users[0], user);
});

test('maps an array field whole with a list mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUsers(users) */
  abstract toOutput(source: { users: UserModel[] }): { users: UserDto[] };
  /** @map . = toUser(.) */
  abstract toUsers(source: UserModel[]): UserDto[];
  abstract toUser(source: UserModel): UserDto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toOutput({ users: [{ id: 'u1', firstName: 'Ada', secret: 'x' }] }), {
		users: [{ id: 'u1', firstName: 'Ada' }],
	});
});

test('maps a nullable array field element-wise and omits it when empty', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUser(users) */
  abstract toOutput(source: { users: UserModel[] | null }): { users?: UserDto[] };
  abstract toUser(source: UserModel): UserDto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toOutput({ users: [{ id: 'u1', firstName: 'Ada', secret: 'x' }] }), {
		users: [{ id: 'u1', firstName: 'Ada' }],
	});
	assert.deepEqual(Object.hasOwn(mapper.toOutput({ users: null }), 'users'), false);
});

test('bridges a nullable element to a nullable target element when mapping elements', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUser(users) */
  abstract toOutput(source: { users: (UserModel | null)[] }): { users: (UserDto | null)[] };
  abstract toUser(source: UserModel): UserDto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(
		mapper.toOutput({ users: [{ id: 'u1', firstName: 'Ada', secret: 'x' }, null] }),
		{
			users: [{ id: 'u1', firstName: 'Ada' }, null],
		},
	);
});

test('generates a list mapping method from an element mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: UserModel): UserDto;
  /** @map . = toDto(.) */
  abstract toDtos(source: UserModel[]): UserDto[];
}`,
	);
	const user = { id: 'u1', firstName: 'Ada', secret: 'hidden' };

	// Act
	const mapper = await execute(f);
	const result = mapper.toDtos([user]);

	// Assert
	assert.deepEqual(result, [{ id: 'u1', firstName: 'Ada' }]);
	assert.notEqual(result[0], user);
});

test('generates a list mapping method over a readonly source', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: UserModel): UserDto;
  /** @map . = toDto(.) */
  abstract toDtos(source: readonly UserModel[]): UserDto[];
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDtos([{ id: 'u1', firstName: 'Ada', secret: 'x' }]), [
		{ id: 'u1', firstName: 'Ada' },
	]);
});

test('copies a list mapping method of scalars without an annotation', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toIds(source: string[]): string[];
}`,
	);
	const ids = ['a'];

	// Act
	const mapper = await execute(f);
	const result = mapper.toIds(ids);

	// Assert
	assert.deepEqual(result, ['a']);
	assert.notEqual(result, ids);
});

for (const { name, contract, expected } of [
	{
		name: 'rejects an element rule on a method that builds one target from a list',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = toDto(.) */
  abstract toDtos(source: UserModel[]): UserDto;
  abstract toDto(source: UserModel): UserDto;
}`,
		expected: /'\.' as the target takes a source path to flatten/,
	},
	{
		name: 'rejects a single source mapped to a list target',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = toDto(.) */
  abstract toDtos(source: UserModel): UserDto[];
  abstract toDto(source: UserModel): UserDto;
}`,
		expected: /must have an array source and an array target/,
	},
	{
		name: 'rejects a nullable list source',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = toDto(.) */
  abstract toDtos(source: UserModel[] | null): UserDto[];
  abstract toDto(source: UserModel): UserDto;
}`,
		expected: /must have an array source and an array target/,
	},
	{
		name: 'rejects a field rule beside the element rule on a list mapping method',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /**
   * @map . = toDto(.)
   * @map id = other
   */
  abstract toDtos(source: UserModel[]): UserDto[];
  abstract toDto(source: UserModel): UserDto;
}`,
		expected: /A list mapping method maps elements, not fields/,
	},
	{
		name: 'rejects a list converter that cannot accept the list',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = toUsers(.) */
  abstract toDtos(source: UserModel[]): UserDto[];
  protected toUsers(users: string[]): UserDto[] { return users.map((id) => ({ id, firstName: id })); }
}`,
		expected: /Converter 'toUsers' cannot accept the source \(UserModel\[\]\)/,
	},
	{
		name: 'rejects a field rule on a list mapping method',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toDto(users) */
  abstract toDtos(source: UserModel[]): UserDto[];
  abstract toDto(source: UserModel): UserDto;
}`,
		expected: /A list mapping method maps elements, not fields/,
	},
	{
		name: 'rejects a list mapping method of objects without a rule',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toDtos(source: UserModel[]): UserDto[];
}`,
		expected: /Method 'toDtos': nothing maps UserModel\[\] to UserDto\[\]/,
	},
	{
		name: 'rejects an element mapping method that cannot produce the target elements',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = toOther(.) */
  abstract toDtos(source: UserModel[]): UserDto[];
  abstract toOther(source: UserModel): { id: string };
}`,
		expected: /Mapping method 'toOther' cannot produce elements of the target/,
	},
	{
		name: 'rejects a nullable element that the target elements cannot hold',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map users = toUser(users) */
  abstract toOutput(source: { users: (UserModel | null)[] }): { users: UserDto[] };
  abstract toUser(source: UserModel): UserDto;
}`,
		expected: /elements of 'users' allow null/,
	},
	{
		name: 'rejects a nullable scalar element that the target elements cannot hold',
		contract: `/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: (string | null)[] }): { items: string[] };
}`,
		expected: /nothing maps/,
	},
	{
		name: 'rejects a tuple as the whole source',
		contract: `/** @mapper */
export abstract class Mapper {
  abstract toDto(source: [string, number]): { id: string };
}`,
		expected: /must be a concrete object shape or an array/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(t, contract);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a list mapping method calls a mapper in another file', async (t) => {
	// Arrange
	const f = mappers(t, {
		'User.ts': USER_MAPPER,
		'Sensor.ts': `import { getMapper } from 'mappergen';
import type { UserModel } from './User.js';
import { UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  /** @map . = UserMapping.toUser(.) */
  abstract toUsers(source: UserModel[]): UserPublicModel[];
}
export const sensors = getMapper(SensorMapping);`,
	});

	// Act
	const emitted = await executeFile(f, 'Sensor.js');

	// Assert
	assert.deepEqual(handwrittenErrors(f), []);
	assert.deepEqual(
		emitted.sensors.toUsers([OWNER]).map((user: object) => ({ ...user })),
		[{ id: 'u1', firstName: 'Ada' }],
	);
});

for (const { name, contract, expected } of [
	{
		name: 'rejects an array field of objects without a rule, instead of sharing and leaking them',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toOutput(source: { users: UserModel[] }): { users: UserDto[] };
}`,
		expected: /Field 'users': nothing maps/,
	},
	{
		name: 'rejects a nested array field of objects without a rule',
		contract: `${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toOutput(source: { groups: UserModel[][] }): { groups: UserDto[][] };
}`,
		expected: /Field 'groups': nothing maps/,
	},
	{
		name: 'rejects array elements whose payloads differ',
		contract: `/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { items: (number | null)[] }): { items: (string | undefined)[] };
}`,
		expected: /Field 'items': nothing maps/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(t, contract);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('reports every error in a build at once, across fields, methods and mappers', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { id: number }): { id: string; missing: boolean };
  abstract toOther(source: { name: string }): { name: number };
}
/** @mapper */
export abstract class Empty {}`,
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		(error: Error) => {
			const reported = error.message.split('\n');
			assert.match(reported[0] ?? '', /Field 'id': nothing maps number to string/);
			assert.match(reported[1] ?? '', /Unmapped target 'missing'/);
			assert.match(reported[2] ?? '', /Field 'name': nothing maps string to number/);
			assert.match(reported[3] ?? '', /at least one abstract mapping method/);
			assert.equal(reported.length, 4);
			return true;
		},
	);
});

// The generator decides what a named method is: abstract ones are generated mapping
// methods, concrete ones are converters. `.` is the whole value on either side.
test('a concrete method named in a rule is a converter and an abstract one a mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /**
   * @map assignee = toAssignee(assignee)
   * @map reviewer = pick(reviewer)
   */
  abstract toOutput(source: { assignee: UserModel; reviewer: UserModel }): { assignee: UserDto; reviewer: string };
  abstract toAssignee(source: UserModel): UserDto;
  protected pick(value: UserModel): string { return value.firstName; }
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toOutput({
		assignee: { id: '1', firstName: 'Ada', secret: 'x' },
		reviewer: { id: '2', firstName: 'Alan', secret: 'y' },
	});

	// Assert
	assert.deepEqual(result, { assignee: { id: '1', firstName: 'Ada' }, reviewer: 'Alan' });
});

test('a converter or mapping method may take the whole source', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { first: string; last: string; id: string }
interface OwnerDto { id: string; name: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map fullName = join(.)
   * @map owner = toOwner(.)
   */
  abstract toDto(source: Row): { id: string; fullName: string; owner: OwnerDto };
  /** @map name = join(.) */
  abstract toOwner(source: Row): OwnerDto;
  protected join(row: Row): string { return row.first + ' ' + row.last; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ first: 'Ada', last: 'Lovelace', id: '1' }), {
		id: '1',
		fullName: 'Ada Lovelace',
		owner: { id: '1', name: 'Ada Lovelace' },
	});
});

test('a list converter taking the whole list is called once', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  /** @map . = pickNames(.) */
  abstract toNames(source: UserModel[]): string[];
  protected pickNames(users: UserModel[]): string[] { return users.map((u) => u.firstName); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toNames([{ id: '1', firstName: 'Ada', secret: 'x' }]), ['Ada']);
});

test('@ignore leaves an optional target out and keeps a class default', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class Dto { id!: string; note?: string; status = 'new'; flags: string[] | undefined; }
/** @mapper */
export abstract class Mapper {
  /**
   * @ignore note
   * @ignore status
   * @ignore flags
   */
  abstract toDto(source: { id: string }): Dto;
  /** @ignore note */
  abstract toPlain(source: { id: string }): { id: string; note?: string };
}`,
	);

	// Act
	const mapper = await execute(f);
	const dto = mapper.toDto({ id: '1' });

	// Assert
	assert.equal(dto.id, '1');
	assert.equal(dto.note, undefined);
	assert.equal(dto.status, 'new');
	assert.deepEqual(mapper.toPlain({ id: '1' }), { id: '1' });
});

for (const { name, mapper, expected } of [
	{
		name: 'rejects @ignore on a required target without a default',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @ignore name */
  abstract toDto(source: { id: string }): { id: string; name: string };
}`,
		expected: /Target 'name' cannot be ignored: it is required and has no default/,
	},
	{
		name: 'rejects @ignore of an unknown target',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @ignore nam */
  abstract toDto(source: { id: string }): { id: string; name?: string };
}`,
		expected: /Unknown target field 'nam'/,
	},
	{
		name: 'rejects a malformed @ignore',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @ignore name = id */
  abstract toDto(source: { id: string }): { id: string; name?: string };
}`,
		expected: /Expected @ignore target/,
	},
	{
		name: 'rejects @ignore on a list mapping method',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @ignore name */
  abstract toDtos(source: string[]): string[];
}`,
		expected: /A list mapping method maps elements, not fields/,
	},
	{
		name: 'suggests @map for a misspelled tag',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @maps name = label */
  abstract toDto(source: { label: string }): { name: string };
}`,
		expected: /Unknown tag '@maps'\. Did you mean '@map'\?/,
	},
	{
		name: 'suggests @ignore for a misspelled tag',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @ignor name */
  abstract toDto(source: { id: string }): { id: string; name?: string };
}`,
		expected: /Unknown tag '@ignor'\. Did you mean '@ignore'\?/,
	},
	{
		name: 'suggests @mapper for a misspelled class tag',
		mapper: `/** @mappr */
export abstract class Mapper {
  abstract toDto(source: { id: string }): { id: string };
}`,
		expected: /Unknown tag '@mappr'\. Did you mean '@mapper'\?/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(t, mapper);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

// Mapper files are found in the project's own tsconfig; nothing else is read as a root.
test('only files that can hold a mapper are read as mapping roots', (t) => {
	// Arrange: the application file has a type error MapperGen has no business reporting.
	const f = mappers(t, {
		'app.ts': 'export const answer: string = 42;',
		'Mapper.ts': `/** @mapper */
export abstract class Mapper { abstract toDto(source: { id: string }): { id: string }; }`,
	});

	// Act
	const compiled = generate(ts, f.project);

	// Assert
	assert.deepEqual([...compiled.keys()], [join(f.dir, 'Mapper.ts')]);
});

test('reports a tsconfig that only references other projects', (t) => {
	// Arrange: the shape several Vite templates give the root tsconfig.json.
	const f = fixture(t, '');
	writeFileSync(
		f.project,
		JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] }),
	);
	writeFileSync(
		join(f.dir, 'tsconfig.app.json'),
		JSON.stringify({ compilerOptions: { strict: true }, include: ['*.ts'] }),
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		/includes no source files of its own, only project references\. Point MapperGen at the tsconfig that includes your source/,
	);
});

// Inference: a method whose types fit is found without a rule, when exactly one does.
const DECIMAL = `class Decimal { constructor(public text: string) {} }`;

test('a converter is found by its types when the field cannot be copied', async (t) => {
	// Arrange: `note` could pass through `trim`, but a copy needs no converter.
	const f = fixture(
		t,
		`${DECIMAL}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { amount: Decimal; note: string }): { amount: number; note: string };
  protected toNumber(value: Decimal): number { return Number(value.text); }
  trim(value: string): string { return value.trim(); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ amount: { text: '2.5' }, note: ' x ' }), {
		amount: 2.5,
		note: ' x ',
	});
});

test('a converter declared for the nullable type wins over one that needs bridging', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${DECIMAL}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { amount: Decimal | null }): { amount: number | undefined };
  toNumber(value: Decimal): number { return 1; }
  protected toOptionalNumber(value: Decimal | null): number | undefined { return value === null ? undefined : 2; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ amount: { text: 'x' } }), { amount: 2 });
	assert.deepEqual(mapper.toDto({ amount: null }), { amount: undefined });
});

test('a converter that cannot take null is bridged: the target decides what an empty value becomes', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${DECIMAL}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { amount: Decimal | null; rate: Decimal | null }): { amount: number | undefined; rate?: number };
  protected toNumber(value: Decimal): number { return Number(value.text); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ amount: { text: '1' }, rate: { text: '2' } }), {
		amount: 1,
		rate: 2,
	});
	assert.deepEqual(mapper.toDto({ amount: null, rate: null }), { amount: undefined });
});

test('a nested object and an array of objects are mapped by the one mapping method with their types', async (t) => {
	// Arrange: the whole list fits `toUsers`, so it is preferred over mapping element by element.
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toOutput(source: { owner: UserModel; users: UserModel[] }): { owner: UserDto; users: UserDto[] };
  abstract toUser(source: UserModel): UserDto;
  abstract toUsers(source: UserModel[]): UserDto[];
}`,
	);

	// Act
	const code = generate(ts, f.project).get(f.source) ?? '';
	const mapper = await execute(f);

	// Assert
	assert.match(code, /"owner": this\.toUser\(source\["owner"\]\)/);
	assert.match(code, /"users": this\.toUsers\(source\["users"\]\)/);
	assert.deepEqual(
		mapper.toOutput({
			owner: { id: '1', firstName: 'Ada', secret: 'x' },
			users: [{ id: '2', firstName: 'Alan', secret: 'y' }],
		}),
		{ owner: { id: '1', firstName: 'Ada' }, users: [{ id: '2', firstName: 'Alan' }] },
	);
});

test('a mapping method can be inferred for a recursive structure', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Node { id: string; parent: Node | null }
interface NodeDto { id: string; parent?: NodeDto }
/** @mapper */
export abstract class Mapper {
  abstract toNode(source: Node): NodeDto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toNode({ id: '1', parent: { id: '0', parent: null } }), {
		id: '1',
		parent: { id: '0' },
	});
});

test('a list mapping method without a rule finds the element mapping method', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: UserModel): UserDto;
  abstract toDtos(source: readonly UserModel[]): UserDto[];
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDtos([{ id: '1', firstName: 'Ada', secret: 'x' }]), [
		{ id: '1', firstName: 'Ada' },
	]);
});

test('a mapping method on another mapper is inferred and imported', async (t) => {
	// Arrange: nothing imports UserMapping, so the generated code has to.
	const f = mappers(t, {
		'User.ts': USER_MAPPER,
		'Sensor.ts': `import type { UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
	});

	// Act
	const code = generate(ts, f.project).get(join(f.dir, 'Sensor.ts')) ?? '';
	const module = await executeFile(f, 'Sensor.js');
	const users = await import(pathToFileURL(join(f.dir, 'dist', 'User.js')).href);

	// Assert
	assert.match(
		code,
		/import \{ UserMapping as __mappergenMapperUserMapping \} from "\.\/User\.js";/,
	);
	const result = new module.SensorMapping().toDto({
		owner: { id: '1', firstName: 'Ada', secret: 'x' },
	});
	assert.ok(result.owner instanceof users.UserPublicModel);
	assert.deepEqual({ ...result.owner }, { id: '1', firstName: 'Ada' });
});

test('a mapping method on this mapper wins over one on another mapper', async (t) => {
	// Arrange
	const f = mappers(t, {
		'User.ts': USER_MAPPER,
		'Sensor.ts': `import type { UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
  abstract toOwner(source: UserModel): UserPublicModel;
}`,
	});

	// Act
	const code = generate(ts, f.project).get(join(f.dir, 'Sensor.ts')) ?? '';

	// Assert
	assert.match(code, /"owner": this\.toOwner\(source\["owner"\]\)/);
	assert.doesNotMatch(code, /__mappergenGetMapper/);
});

for (const { name, files, expected } of [
	{
		name: 'rejects two converters with the same types',
		files: {
			'Mapper.ts': `${DECIMAL}
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { amount: Decimal }): { amount: number };
  protected first(value: Decimal): number { return 1; }
  protected second(value: Decimal): number { return 2; }
}`,
		},
		expected:
			/Field 'amount': several methods map Decimal to number: first, second\. Name one with @map amount = method\(amount\)/,
	},
	{
		name: 'rejects two mappers in the project with the same method types, naming their files',
		files: {
			'models.ts': `export interface UserModel { id: string; firstName: string; secret: string }
export class UserPublicModel { id!: string; firstName!: string }`,
			'a/User.ts': `import type { UserModel } from '../models.js';
import { UserPublicModel } from '../models.js';
/** @mapper */
export abstract class UserMapping { abstract toUser(source: UserModel): UserPublicModel; }`,
			'b/User.ts': `import type { UserModel } from '../models.js';
import { UserPublicModel } from '../models.js';
/** @mapper */
export abstract class UserMapping { abstract toUser(source: UserModel): UserPublicModel; }`,
			'Sensor.ts': `import type { UserModel, UserPublicModel } from './models.js';
/** @mapper */
export abstract class SensorMapping {
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`,
		},
		expected:
			/several methods map UserModel to UserPublicModel: UserMapping\.toUser in .*a\/User\.ts, UserMapping\.toUser in .*b\/User\.ts/,
	},
	{
		name: 'rejects an any source without a method declared for unknown',
		files: {
			'Mapper.ts': `/** @mapper */
export abstract class Mapper {
  /** @map changes = parse(changes) */
  abstract toDto(source: { changes: any }): { changes: string[] };
  protected parse(value: string): string[] { return [value]; }
}`,
		},
		expected: /Converter 'parse' cannot accept field 'changes' \(any\)/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = mappers(t, files, {}, ['**/*.ts']);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('an any or unknown source goes through a method declared for unknown, named or inferred', async (t) => {
	// Arrange: the shape of a JSON column from a database is checked by the converter.
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /** @map changes = parse(changes) */
  abstract toDto(source: { changes: any; extra: unknown }): { changes: string[]; extra: string[] };
  protected parse(value: unknown): string[] { return Array.isArray(value) ? value.map(String) : []; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ changes: [1, 2], extra: 'no' }), {
		changes: ['1', '2'],
		extra: [],
	});
});

test('intersection types are object shapes on both sides', async (t) => {
	// Arrange: the shape a Prisma payload with includes takes.
	const f = fixture(
		t,
		`interface Row { id: string; secret: string }
interface Extra { tag: string }
interface Dto { id: string }
interface DtoExtra { tag: string }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row & Extra): Dto & DtoExtra;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: '1', secret: 'x', tag: 't' }), { id: '1', tag: 't' });
});

test('a converter taking one element is applied to each element of an array', async (t) => {
	// Arrange: inferred for `tags`, named for `labels`; empty elements take the target element's form.
	const f = fixture(
		t,
		`interface Tag { name: string }
/** @mapper */
export abstract class Mapper {
  /** @map labels = nameOf(labels) */
  abstract toDto(source: { tags: Tag[]; labels: (Tag | null)[] }): { tags: string[]; labels: (string | undefined)[] };
  protected nameOf(tag: Tag): string { return tag.name; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ tags: [{ name: 'a' }], labels: [{ name: 'b' }, null] }), {
		tags: ['a'],
		labels: ['b', undefined],
	});
});

test('among structural look-alikes, the method declared for the exact types wins', async (t) => {
	// Arrange: Reference and Output have the same fields, so each method's result fits either target.
	const f = fixture(
		t,
		`interface Category { id: string; name: string }
class Reference { id!: string; name!: string }
class Output { id!: string; name!: string }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { category: Category | null; parent: Category }): { category?: Output; parent: Reference };
  abstract toOutput(source: Category): Output;
  abstract toReference(source: Category): Reference;
}`,
	);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ category: { id: '1', name: 'a' }, parent: { id: '2', name: 'b' } });

	// Assert
	assert.equal(result.category.constructor.name, 'Output');
	assert.equal(result.parent.constructor.name, 'Reference');
});

test('a method declared for the exact types beats a look-alike that takes the whole list', async (t) => {
	// Arrange: `toEvents` returns a structurally compatible list, but `toEntry` is declared for the element type.
	const f = fixture(
		t,
		`interface Entry { id: string; action: string; note: string }
class EntryDto { id!: string; action!: string; note?: string }
class EventDto { id!: string; action!: string }
/** @mapper */
export abstract class Mapper {
  abstract toDetail(source: { history: Entry[] }): { history: EntryDto[] };
  abstract toTrack(source: { history: Entry[] }): { history: EventDto[] };
  abstract toEntry(source: Entry): EntryDto;
  protected toEvents(entries: Entry[]): EventDto[] { return entries.filter((e) => e.action !== 'internal').map((e) => ({ id: e.id, action: e.action })); }
}`,
	);

	// Act
	const mapper = await execute(f);
	const history = [{ id: '1', action: 'internal', note: 'n' }];

	// Assert
	assert.deepEqual(
		mapper.toDetail({ history }).history.map((e: object) => ({ ...e })),
		[{ id: '1', action: 'internal', note: 'n' }],
	);
	assert.deepEqual(mapper.toTrack({ history }), { history: [] });
});

// Paths and form: nested source paths, flattening, constants, defaults and value mappings.
test('a nested source path reads through the source, bridging empty values along the way', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { organisation: { name: string }; owner: { phone: string | null } | null; boxes: string[]; _count: { teams: number } }
interface Dto { orgName: string; ownerPhone: string | null; boxCount: number; teams: number }
/** @mapper */
export abstract class Mapper {
  /**
   * @map orgName = organisation.name
   * @map ownerPhone = owner.phone
   * @map boxCount = boxes.length
   * @map teams = _count.teams
   */
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const code = generate(ts, f.project).get(f.source) ?? '';
	const mapper = await execute(f);

	// Assert
	assert.match(code, /source\["owner"\]\?\.\["phone"\] \?\? null/);
	assert.match(code, /source\["organisation"\]\["name"\]/);
	const row = {
		organisation: { name: 'Acme' },
		owner: null,
		boxes: ['a', 'b'],
		_count: { teams: 3 },
	};
	assert.deepEqual(mapper.toDto(row), { orgName: 'Acme', ownerPhone: null, boxCount: 2, teams: 3 });
	assert.equal(mapper.toDto({ ...row, owner: { phone: '123' } }).ownerPhone, '123');
});

test('@map . = path fills target fields from that source first', async (t) => {
	// Arrange: `name` lives on the user, `id` on the row; the user may be missing.
	const f = fixture(
		t,
		`interface Row { id: string; user: { name: string; email: string } | null }
interface Dto { id: string; name?: string; email: string | undefined }
/** @mapper */
export abstract class Mapper {
  /** @map . = user */
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: '1', user: { name: 'Ada', email: 'a@x' } }), {
		id: '1',
		name: 'Ada',
		email: 'a@x',
	});
	assert.deepEqual(mapper.toDto({ id: '1', user: null }), { id: '1', email: undefined });
});

test('constants fill a target from a literal', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Dto { id: string; kind: 'expense'; version: number; active: boolean; note: string | null }
/** @mapper */
export abstract class Mapper {
  /**
   * @map kind = 'expense'
   * @map version = 2
   * @map active = true
   * @map note = null
   */
  abstract toDto(source: { id: string }): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: '1' }), {
		id: '1',
		kind: 'expense',
		version: 2,
		active: true,
		note: null,
	});
});

test('@default replaces an empty source value, copied or converted', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${DECIMAL}
interface Row { color: string | null; amount: Decimal | null; label?: string }
interface Dto { color: string; amount: number; label?: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @default color = "000000"
   * @default amount = 0
   * @default label = "none"
   */
  abstract toDto(source: Row): Dto;
  protected toNumber(value: Decimal): number { return Number(value.text); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ color: null, amount: null }), {
		color: '000000',
		amount: 0,
		label: 'none',
	});
	assert.deepEqual(mapper.toDto({ color: 'ff0000', amount: { text: '2' }, label: 'x' }), {
		color: 'ff0000',
		amount: 2,
		label: 'x',
	});
});

test('a method between two literal unions maps values: same names automatically, the rest by rule', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`type RowStatus = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
type DtoStatus = 'Active' | 'Done' | 'Cancelled' | 'Unused';
type Level = 1 | 2;
type LevelName = 'low' | 'high' | 'in between';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: { status: RowStatus; level: Level }): { status: DtoStatus; level: LevelName };

  /**
   * @map Active = ACTIVE
   * @map Done = COMPLETED
   * @map Cancelled = CANCELLED
   */
  abstract toStatus(source: RowStatus): DtoStatus;

  /**
   * @map low = 1
   * @map "in between" = 2
   */
  abstract toLevel(source: Level): LevelName;

  abstract widen(source: 'a' | 'b'): 'a' | 'b' | 'c';
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ status: 'COMPLETED', level: 2 }), {
		status: 'Done',
		level: 'in between',
	});
	assert.equal(mapper.toStatus('CANCELLED'), 'Cancelled');
	assert.equal(mapper.widen('b'), 'b');
});

for (const { name, mapper, expected } of [
	{
		name: 'rejects a nested source path with a missing segment',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map phone = owner.nam */
  abstract toDto(source: { owner: { name: string } }): { phone: string };
}`,
		expected: /Source path 'owner\.nam' is missing: \{ name: string; \} has no field 'nam'/,
	},
	{
		name: 'rejects a nested path through an empty value when the target has no room',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map phone = owner.phone */
  abstract toDto(source: { owner: { phone: string } | null }): { phone: string };
}`,
		expected:
			/Field 'phone': string \| undefined is not assignable to string; make the target optional/,
	},
	{
		name: 'rejects a field found both on the source and on a flattened source',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map . = user */
  abstract toDto(source: { id: string; user: { id: string; name: string } }): { id: string; name: string };
}`,
		expected:
			/Field 'id' is found in several places: 'id', 'user\.id'\. Name one with @map id = user\.id/,
	},
	{
		name: 'rejects flattening from a method or a literal',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map . = "x" */
  abstract toDto(source: { id: string }): { id: string };
}`,
		expected: /'\.' as the target takes a source path to flatten/,
	},
	{
		name: 'rejects a constant of the wrong type',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map count = "many" */
  abstract toDto(source: { id: string }): { id: string; count: number };
}`,
		expected: /Field 'count': "many" is not assignable to number/,
	},
	{
		name: 'rejects a default of the wrong type',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @default count = "many" */
  abstract toDto(source: { count: number | null }): { count: number };
}`,
		expected: /Field 'count': default "many" is not assignable to number/,
	},
	{
		name: 'rejects a default that can never apply',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @default count = 0 */
  abstract toDto(source: { count: number }): { count: number };
}`,
		expected: /@default for 'count' is never used: field 'count' \(number\) is always present/,
	},
	{
		name: 'rejects a malformed default',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @default count */
  abstract toDto(source: { count: number | null }): { count: number };
}`,
		expected: /Expected @default target = "value"/,
	},
	{
		name: 'rejects a source value without a target value',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map Done = COMPLETED */
  abstract toStatus(source: 'ACTIVE' | 'COMPLETED' | 'CANCELLED'): 'Active' | 'Done';
}`,
		expected:
			/Method 'toStatus': source values "ACTIVE", "CANCELLED" have no target value of the same name/,
	},
	{
		name: 'rejects a value rule naming a value that does not exist',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map Finished = COMPLETED */
  abstract toStatus(source: 'COMPLETED'): 'Done';
}`,
		expected: /"Finished" is not a value of "Done"/,
	},
	{
		name: 'rejects TypeScript enums in a value mapping',
		mapper: `enum Status { Active = 'ACTIVE' }
/** @mapper */
export abstract class Mapper {
  abstract toStatus(source: Status): 'ACTIVE';
}`,
		expected: /TypeScript enums are not supported in value mappings yet/,
	},
	{
		name: 'rejects a value as the target of an object mapping',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map "x" = id */
  abstract toDto(source: { id: string }): { id: string };
}`,
		expected: /"x" is a value, not a field/,
	},
]) {
	test(name, (t) => {
		// Arrange
		const f = fixture(t, mapper);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

// CommonJS projects: the generated imports have to resolve and run under require().
for (const { name, compilerOptions } of [
	{
		name: 'module node16 in a CommonJS package',
		compilerOptions: { module: 'Node16', moduleResolution: 'Node16' },
	},
	{
		name: 'module commonjs with node10 resolution',
		compilerOptions: { module: 'CommonJS', moduleResolution: 'Node10', ignoreDeprecations: '6.0' },
	},
]) {
	test(`calls across mappers from CommonJS output: ${name}`, async (t) => {
		// Arrange
		const f = mappers(
			t,
			{
				'User.ts': USER_MAPPER,
				'Mapper.ts': `import { getMapper } from 'mappergen';
import type { UserModel, UserPublicModel } from './User.js';
/** @mapper */
export abstract class SensorMapping {
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}
export const sensors = getMapper(SensorMapping);`,
			},
			compilerOptions,
			['*.ts'],
			{ type: 'commonjs' },
		);

		// Act
		const module = await executeFile(f, 'Mapper.js');
		const result = module.sensors.toDto({
			owner: { id: 'u1', firstName: 'Ada', secret: 'hidden' },
		});

		// Assert
		assert.deepEqual({ ...result.owner }, { id: 'u1', firstName: 'Ada' });
		assert.match(readFileSync(join(f.dir, 'dist', 'Mapper.js'), 'utf8'), /require\("mappergen"\)/);
	});
}

test('maps from a mapped type whose properties have no declarations of their own', async (t) => {
	// Arrange: the shape Prisma payload types take, built from keys rather than written out.
	const f = fixture(
		t,
		`type Keys = 'id' | 'name';
type Row = { [K in Keys]: string } & { roles: { [K in 'role' | 'orgId']: string }[] };
interface RoleDto { role: string; orgId: string }
interface Dto { id: string; name: string; roles: RoleDto[] }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
  abstract toRole(source: Row['roles'][number]): RoleDto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(
		mapper.toDto({ id: '1', name: 'Ada', roles: [{ role: 'ADMIN', orgId: 'o1' }] }),
		{
			id: '1',
			name: 'Ada',
			roles: [{ role: 'ADMIN', orgId: 'o1' }],
		},
	);
});

const CRUD = `export interface UserRow { id: string; firstName: string; email: string; createdAt: Date; nickname?: string }
export interface UserDto { id: string; name: string; email: string; createdAt: string; nickname?: string }`;

test('updates an existing target in place', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${CRUD}
/** @mapper */
export abstract class Mapper {
  /** @map name = firstName */
  abstract update(target: UserDto, source: UserRow): void;
  toIso(value: Date): string { return value.toISOString(); }
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';
	const createdAt = new Date('2024-01-02T03:04:05.000Z');

	// Act
	const mapper = await execute(f);
	const dto: Record<string, unknown> = {
		id: 'old',
		name: 'Old',
		email: 'old@x',
		createdAt: '',
		nickname: 'ada',
	};
	const result = mapper.update(dto, { id: 'u1', firstName: 'Ada', email: 'ada@x', createdAt });

	// Assert
	assert.equal(result, undefined);
	assert.match(code, /update\(target: UserDto, source: UserRow\): void/);
	assert.doesNotMatch(code, /new |return target/);
	assert.deepEqual(dto, {
		id: 'u1',
		name: 'Ada',
		email: 'ada@x',
		createdAt: '2024-01-02T03:04:05.000Z',
	});
	mapper.update(dto, { id: 'u1', firstName: 'Ada', email: 'ada@x', createdAt, nickname: 'ada' });
	assert.equal((dto as Record<string, unknown>).nickname, 'ada');
});

test('updates a class instance and leaves ignored and hidden fields alone', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class UserEntity {
  id = '';
  name = '';
  version = 0;
  private touched = 0;
  touch(): void { this.touched++; }
}
/** @mapper */
export abstract class Mapper {
  /** @ignore version */
  abstract update(target: UserEntity, source: { id: string; name: string }): void;
}`,
	);

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const mapper = new module.Mapper();
	const entity = new module.UserEntity();
	entity.version = 3;
	mapper.update(entity, { id: 'u1', name: 'Ada' });

	// Assert
	assert.ok(entity instanceof module.UserEntity);
	assert.equal(entity.id, 'u1');
	assert.equal(entity.name, 'Ada');
	assert.equal(entity.version, 3);
});

test('an update method still needs every target to be covered unless it is ignored', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract update(target: { id: string; name: string }, source: { id: string }): void;
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /Unmapped target 'name'/);
});

for (const { name, mapper, expected } of [
	{
		name: 'a void method with one parameter',
		mapper: `abstract update(source: { id: string }): void;`,
		expected: /An update method takes the target first and then the source/,
	},
	{
		name: 'a readonly list update',
		mapper: `abstract update(target: readonly { id: string }[], source: { id: string }[]): void;`,
		expected: /cannot be filled in place, so return it instead/,
	},
	{
		name: 'a Set update',
		mapper: `abstract update(target: Set<string>, source: Set<string>): void;`,
		expected: /cannot be filled in place, so return it instead/,
	},
	{
		name: 'a value update',
		mapper: `abstract update(target: 'a' | 'b', source: 'A' | 'B'): void;`,
		expected: /Values cannot be updated in place/,
	},
	{
		name: 'an optional parameter',
		mapper: `abstract toDto(source: { id: string }, viewer?: { id: string }): { id: string };`,
		expected: /required typed parameters/,
	},
	{
		name: "a source parameter called 'target' on a multi-source update",
		mapper: `abstract update(target: { id: string; role: string }, source: { id: string }, target2: { role: string }): void;
  abstract other(target: { id: string }, source: { id: string }, target: { role: string }): void;`,
		expected: /'target' is the first parameter; rename the source/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  ${mapper}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('an update method is never picked up as a converter for a field', (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; owner: { id: string; name: string } }
interface Dto { id: string; owner: { id: string } }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
  abstract updateOwner(target: { id: string }, source: { id: string; name: string }): void;
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /Unmapped target 'owner'.*nested object|owner/);
});

const MULTI = `export interface Row { id: string; name: string; orgId: string }
export interface Viewer { id: string; role: 'admin' | 'user'; org: { id: string; name: string }; theme?: string }
export interface Dto { id: string; name: string; role: 'admin' | 'user'; orgName: string; theme?: string }`;

test('maps from several source parameters by name', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${MULTI}
/** @mapper */
export abstract class Mapper {
  /**
   * @map id = row.id
   * @map orgName = viewer.org.name
   */
  abstract toDto(row: Row, viewer: Viewer): Dto;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const row = { id: 'r1', name: 'Ada', orgId: 'o1' };
	const viewer = { id: 'v1', role: 'admin' as const, org: { id: 'o1', name: 'Acme' } };

	// Assert
	assert.match(code, /toDto\(row: Row, viewer: Viewer\): Dto/);
	assert.doesNotMatch(code, /\bsource\b/);
	assert.deepEqual(mapper.toDto(row, viewer), {
		id: 'r1',
		name: 'Ada',
		role: 'admin',
		orgName: 'Acme',
	});
	assert.deepEqual(mapper.toDto(row, { ...viewer, theme: 'dark' }).theme, 'dark');
});

test('a field found in several parameters must be named', (t) => {
	// Arrange
	const f = fixture(
		t,
		`${MULTI}
/** @mapper */
export abstract class Mapper {
  /** @map orgName = viewer.org.name */
  abstract toDto(row: Row, viewer: Viewer): Dto;
}`,
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		/Field 'id' is found in several places: 'row\.id', 'viewer\.id'\. Name one with @map id = viewer\.id/,
	);
});

test('a parameter name wins over a field of that name, and the whole parameter can be mapped', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; viewer: string }
interface Viewer { id: string; name: string }
interface Dto { id: string; label: string; actor: { name: string } }
/** @mapper */
export abstract class Mapper {
  /**
   * @map id = row.id
   * @map label = row.viewer
   * @map actor = toActor(viewer)
   */
  abstract toDto(row: Row, viewer: Viewer): Dto;
  abstract toActor(source: Viewer): { name: string };
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: 'r1', viewer: 'shown' }, { id: 'v1', name: 'Ada' }), {
		id: 'r1',
		label: 'shown',
		actor: { name: 'Ada' },
	});
});

for (const { name, rules, expected } of [
	{
		name: 'a missing field across parameters',
		rules: '@map id = row.id',
		expected: /Unmapped target 'orgName': no parameter has a field 'orgName'/,
	},
	{
		name: "'.' with several parameters",
		rules: '@map id = row.id\n   * @map orgName = toName(.)',
		expected: /With several source parameters, '\.' names none of them; write 'row' or 'viewer'/,
	},
	{
		name: 'a wrong path inside a named parameter',
		rules: '@map id = row.id\n   * @map orgName = viewer.org.title',
		expected: /Source path 'viewer\.org\.title' is missing: .* has no field 'title'/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${MULTI}
/** @mapper */
export abstract class Mapper {
  /**
   * ${rules}
   */
  abstract toDto(row: Row, viewer: Viewer): Dto;
  toName(value: { id: string; name: string }): string { return value.name; }
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a method with several sources is never found by type for a field', (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; owner: { id: string } }
interface Dto { id: string; owner: { id: string; role: string } }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
  abstract toOwner(owner: { id: string }, viewer: { role: string }): { id: string; role: string };
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /owner/);
});

test('updates from several sources', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${MULTI}
/** @mapper */
export abstract class Mapper {
  /**
   * @map id = row.id
   * @map orgName = viewer.org.name
   */
  abstract update(target: Dto, row: Row, viewer: Viewer): void;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const dto: Record<string, unknown> = {
		id: '',
		name: '',
		role: 'user',
		orgName: '',
		theme: 'light',
	};
	mapper.update(
		dto,
		{ id: 'r1', name: 'Ada', orgId: 'o1' },
		{ id: 'v1', role: 'admin', org: { id: 'o1', name: 'Acme' } },
	);

	// Assert
	assert.match(code, /update\(target: Dto, row: Row, viewer: Viewer\): void/);
	assert.deepEqual(dto, { id: 'r1', name: 'Ada', role: 'admin', orgName: 'Acme' });
});

const INVERSE = `export interface Row { id: string; firstName: string; createdAt: Date; status: 'ACTIVE' | 'ARCHIVED' }
export interface Dto { id: string; name: string; createdAt: string; status: 'active' | 'archived' }`;

test('an inverse method mirrors the renames of its sibling and finds converters the other way', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${INVERSE}
/** @mapper */
export abstract class Mapper {
  /** @map name = firstName */
  abstract toDto(source: Row): Dto;
  /** @inverse toDto */
  abstract toRow(source: Dto): Row;
  /**
   * @map active = ACTIVE
   * @map archived = ARCHIVED
   */
  abstract toStatus(source: Row['status']): Dto['status'];
  /** @inverse toStatus */
  abstract fromStatus(source: Dto['status']): Row['status'];
  toIso(value: Date): string { return value.toISOString(); }
  toDate(value: string): Date { return new Date(value); }
}`,
	);
	const createdAt = new Date('2024-01-02T03:04:05.000Z');

	// Act
	const mapper = await execute(f);
	const dto = mapper.toDto({ id: 'u1', firstName: 'Ada', createdAt, status: 'ARCHIVED' });
	const row = mapper.toRow(dto);

	// Assert
	assert.deepEqual(dto, {
		id: 'u1',
		name: 'Ada',
		createdAt: '2024-01-02T03:04:05.000Z',
		status: 'archived',
	});
	assert.deepEqual(row, { id: 'u1', firstName: 'Ada', createdAt, status: 'ARCHIVED' });
	assert.equal(mapper.fromStatus('active'), 'ACTIVE');
});

test("an inverse method's own rules win over the mirrored ones", async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; firstName: string; legacyName: string }
interface Dto { id: string; name: string }
/** @mapper */
export abstract class Mapper {
  /** @map name = firstName */
  abstract toDto(source: Row): Dto;
  /**
   * @inverse toDto
   * @map firstName = name
   * @map legacyName = name
   */
  abstract toRow(source: Dto): Row;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toRow({ id: 'u1', name: 'Ada' }), {
		id: 'u1',
		firstName: 'Ada',
		legacyName: 'Ada',
	});
});

test('an inverse mirrors renames, not constants or flattening, and an own rule on an outer field wins over a mirrored path', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; org: { name: string }; firstName: string }
interface Dto { id: string; orgName: string; name: string; kind: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map orgName = org.name
   * @map name = firstName
   * @map kind = "user"
   */
  abstract toDto(source: Row): Dto;
  /**
   * @inverse toDto
   * @map org = toOrg(orgName)
   */
  abstract toRow(source: Dto): Row;
  toOrg(name: string): { name: string } { return { name }; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toRow({ id: 'u1', orgName: 'Acme', name: 'Ada', kind: 'user' }), {
		id: 'u1',
		org: { name: 'Acme' },
		firstName: 'Ada',
	});
});

for (const { name, mapper, expected } of [
	{
		name: 'an unknown method',
		mapper: `/** @inverse toDto */
  abstract toRow(source: { id: string }): { id: string };`,
		expected: /'toDto' is not a mapping method on Mapper/,
	},
	{
		name: 'a converter',
		mapper: `/** @inverse toDto */
  abstract toRow(source: { id: string }): { id: string };
  toDto(source: { id: string }): { id: string } { return source; }`,
		expected: /'toDto' is not a mapping method on Mapper/,
	},
	{
		name: 'itself',
		mapper: `/** @inverse toRow */
  abstract toRow(source: { id: string }): { id: string };`,
		expected: /A method cannot be its own inverse/,
	},
	{
		name: 'two inverses',
		mapper: `abstract a(source: { id: string }): { id: string };
  abstract b(source: { id: string }): { id: string };
  /**
   * @inverse a
   * @inverse b
   */
  abstract toRow(source: { id: string }): { id: string };`,
		expected: /Duplicate @inverse/,
	},
	{
		name: 'a list method',
		mapper: `abstract toDtos(source: { id: string }[]): { id: string }[];
  /** @inverse toDtos */
  abstract toRows(source: { id: string }[]): { id: string }[];`,
		expected: /@inverse applies to object and value mapping methods, not list methods/,
	},
	{
		name: 'bad syntax',
		mapper: `/** @inverse toDto(x) */
  abstract toRow(source: { id: string }): { id: string };`,
		expected: /Expected @inverse method, naming a mapping method on this mapper/,
	},
] as const) {
	test(`rejects @inverse naming ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  ${mapper}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('@ignore * leaves out every target that can do without a value', async (t) => {
	// Arrange: the shape of a Prisma create input, where every column with a default is optional.
	const f = fixture(
		t,
		`export class Entity { id = ''; name = ''; createdAt?: Date; private hidden = 0 }
interface CreateInput { id?: string; name: string; email?: string; createdAt?: Date }
/** @mapper */
export abstract class Mapper {
  /** @ignore * */
  abstract toInput(source: { name: string }): CreateInput;
  /** @ignore * */
  abstract toEntity(source: { name: string }): Entity;
}`,
	);

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const mapper = new module.Mapper();

	// Assert
	assert.deepEqual(mapper.toInput({ name: 'Ada' }), { name: 'Ada' });
	assert.deepEqual(
		{ ...mapper.toEntity({ name: 'Ada' }) },
		{ id: '', name: 'Ada', createdAt: undefined, hidden: 0 },
	);
});

for (const { name, mapper, expected } of [
	{
		name: 'a required target',
		mapper: `/** @ignore * */
  abstract toDto(source: { id: string }): { id: string; name: string };`,
		expected: /Unmapped target 'name': source field 'name' is missing/,
	},
	{
		name: 'a duplicate',
		mapper: `/**
   * @ignore *
   * @ignore *
   */
  abstract toDto(source: { id: string }): { id: string; name?: string };`,
		expected: /Duplicate @ignore \*/,
	},
	{
		name: 'a list method',
		mapper: `/** @ignore * */
  abstract toDtos(source: { id: string }[]): { id: string }[];`,
		expected: /@ignore \* applies to object mapping methods/,
	},
] as const) {
	test(`@ignore * still rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  ${mapper}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('flattens a nested object of one of several sources', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; owner: { name: string; email: string } }
interface Viewer { locale: string }
interface Dto { id: string; name: string; email: string; locale: string }
/** @mapper */
export abstract class Mapper {
  /** @map . = row.owner */
  abstract toDto(row: Row, viewer: Viewer): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(
		mapper.toDto({ id: 'r1', owner: { name: 'Ada', email: 'ada@x' } }, { locale: 'da' }),
		{ id: 'r1', name: 'Ada', email: 'ada@x', locale: 'da' },
	);
});

const ROWS = `export interface Row { id: string; name: string }
export interface Dto { id: string; name: string }`;

test('copies Sets, Maps and records into new instances', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Source { tags: Set<string>; scores: Map<string, number>; byKey: Record<string, number>; nested: Set<string>[] }
interface Target { tags: ReadonlySet<string>; scores: ReadonlyMap<string, number>; byKey: { [key: string]: number }; nested: Set<string>[] }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Source): Target;
}`,
	);
	const tags = new Set(['a', 'b']);
	const scores = new Map([['x', 1]]);
	const byKey = { k: 2 };
	const inner = new Set(['c']);

	// Act
	const mapper = await execute(f);
	const result = mapper.toDto({ tags, scores, byKey, nested: [inner] });

	// Assert
	assert.deepEqual(result, { tags, scores, byKey, nested: [inner] });
	assert.notEqual(result.tags, tags);
	assert.notEqual(result.scores, scores);
	assert.notEqual(result.byKey, byKey);
	assert.notEqual(result.nested[0], inner);
});

test('maps the values of a Set, Map or record with the method for their types', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ROWS}
interface Source { set: Set<Row>; map: Map<number, Row>; record: Record<string, Row>; missing?: Map<string, Row> | null }
interface Target { set: Set<Dto>; map: Map<number, Dto>; record: Record<string, Dto>; missing?: Map<string, Dto> }
/** @mapper */
export abstract class Mapper {
  abstract toTarget(source: Source): Target;
  /** @map name = toUpper(name) */
  abstract toDto(source: Row): Dto;
  toUpper(value: string): string { return value.toUpperCase(); }
}`,
	);
	const row = { id: '1', name: 'ada' };
	const dto = { id: '1', name: 'ADA' };

	// Act
	const mapper = await execute(f);
	const result = mapper.toTarget({
		set: new Set([row]),
		map: new Map([[7, row]]),
		record: { r: row },
		missing: null,
	});

	// Assert
	assert.deepEqual(result, {
		set: new Set([dto]),
		map: new Map([[7, dto]]),
		record: { r: dto },
	});
});

test('a mapping method maps a Set, Map or record of its own', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ROWS}
/** @mapper */
export abstract class Mapper {
  abstract toDtos(source: ReadonlySet<Row>): Set<Dto>;
  /** @map . = toDto(.) */
  abstract toRecord(source: Record<string, Row>): Record<string, Dto>;
  abstract toMap(source: Map<string, Row>): Map<string, Dto>;
  abstract toDto(source: Row): Dto;
}`,
	);
	const row = { id: '1', name: 'Ada' };

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDtos(new Set([row])), new Set([row]));
	assert.deepEqual(mapper.toRecord({ a: row }), { a: row });
	assert.deepEqual(mapper.toMap(new Map([['a', row]])), new Map([['a', row]]));
});

for (const { name, source, target, expected } of [
	{
		name: 'a Set and an array',
		source: 'Set<Row>',
		target: 'Dto[]',
		expected: /must be the same kind of collection/,
	},
	{
		name: 'Maps with different keys',
		source: 'Map<number, Row>',
		target: 'Map<string, Dto>',
		expected: /must be the same kind of collection/,
	},
	{
		name: 'a record and a Map',
		source: 'Record<string, Row>',
		target: 'Map<string, Dto>',
		expected: /must be the same kind of collection/,
	},
] as const) {
	test(`rejects mapping between ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${ROWS}
/** @mapper */
export abstract class Mapper {
  /** @map items = toDto(items) */
  abstract toTarget(source: { items: ${source} }): { items: ${target} };
  abstract toDto(source: Row): Dto;
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a list mapping method needs the same kind of collection on both sides', (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ROWS}
/** @mapper */
export abstract class Mapper {
  abstract toDtos(source: Set<Row>): Dto[];
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /maps a collection to one of the same kind/);
});

test('maps tuples position by position', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ROWS}
interface Source { pair: [string, number]; owner: [Row, Date | null]; pairs: readonly [string, number][]; maybe: [string, string] | null }
interface Target { pair: readonly [string, number]; owner: [Dto, string | null]; pairs: [string, number][]; maybe?: [string, string] }
/** @mapper */
export abstract class Mapper {
  abstract toTarget(source: Source): Target;
  abstract toDto(source: Row): Dto;
  toIso(value: Date): string { return value.toISOString(); }
}`,
	);
	const row = { id: '1', name: 'Ada' };
	const date = new Date('2024-01-02T03:04:05.000Z');

	// Act
	const mapper = await execute(f);
	const result = mapper.toTarget({
		pair: ['a', 1],
		owner: [row, date],
		pairs: [['b', 2]],
		maybe: null,
	});

	// Assert
	assert.deepEqual(result, {
		pair: ['a', 1],
		owner: [row, '2024-01-02T03:04:05.000Z'],
		pairs: [['b', 2]],
	});
	assert.deepEqual(
		mapper.toTarget({ pair: ['a', 1], owner: [row, null], pairs: [], maybe: ['x', 'y'] }).owner,
		[row, null],
	);
});

test('rejects tuples of different lengths', (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  abstract toTarget(source: { pair: [string, number] }): { pair: [string, number, boolean] };
}`,
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		/has 2 elements, but \[string, number, boolean\] has 3/,
	);
});

const SHAPES = `export interface Circle { kind: 'circle'; radius: number }
export interface Square { kind: 'square'; side: number }
export type Shape = Circle | Square;
export interface CircleDto { kind: 'circle'; area: number }
export interface SquareDto { kind: 'square'; area: number }
export type ShapeDto = CircleDto | SquareDto;`;

test('maps a discriminated union by the method for each member', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${SHAPES}
interface Drawing { shapes: Shape[]; main: Shape }
interface DrawingDto { shapes: ShapeDto[]; main: ShapeDto }
/** @mapper */
export abstract class Mapper {
  abstract toDrawing(source: Drawing): DrawingDto;
  abstract toShape(source: Shape): ShapeDto;
  /** @map area = circleArea(radius) */
  abstract toCircle(source: Circle): CircleDto;
  /** @map area = squareArea(side) */
  abstract toSquare(source: Square): SquareDto;
  circleArea(radius: number): number { return Math.round(Math.PI * radius * radius); }
  squareArea(side: number): number { return side * side; }
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);

	// Assert
	assert.match(code, /switch \(source\["kind"\]\)/);
	assert.deepEqual(
		mapper.toDrawing({
			shapes: [{ kind: 'circle', radius: 1 }],
			main: { kind: 'square', side: 3 },
		}),
		{
			shapes: [{ kind: 'circle', area: 3 }],
			main: { kind: 'square', area: 9 },
		},
	);
});

test('a rule names the method for one member of a union', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${SHAPES}
/** @mapper */
export abstract class Mapper {
  /** @map square = toBigSquare(.) */
  abstract toShape(source: Shape): ShapeDto;
  /** @map area = radius */
  abstract toCircle(source: Circle): CircleDto;
  /** @map area = side */
  abstract toSquare(source: Square): SquareDto;
  toBigSquare(source: Square): SquareDto { return { kind: 'square', area: source.side * 100 }; }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toShape({ kind: 'square', side: 2 }), { kind: 'square', area: 200 });
	assert.deepEqual(mapper.toShape({ kind: 'circle', radius: 2 }), { kind: 'circle', area: 2 });
});

test('a union discriminated by numbers switches on them', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface A { type: 1; a: string }
interface B { type: 2; b: string }
interface Out { value: string }
/** @mapper */
export abstract class Mapper {
  abstract toOut(source: A | B): Out;
  /** @map value = a */
  abstract fromA(source: A): Out;
  /** @map value = b */
  abstract fromB(source: B): Out;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toOut({ type: 2, b: 'bee' }), { value: 'bee' });
});

for (const { name, mapper, expected } of [
	{
		name: 'a union without a discriminant',
		mapper: `abstract toOut(source: { a: string } | { b: string }): { value: string };`,
		expected: /needs a discriminant/,
	},
	{
		name: 'a member nothing maps',
		mapper: `abstract toShape(source: Shape): ShapeDto;
  /** @map area = radius */
  abstract toCircle(source: Circle): CircleDto;`,
		expected:
			/Member with kind "square": nothing maps Square to ShapeDto.*@map "square" = method\(\.\)/,
	},
	{
		name: 'a rule for a value the union does not have',
		mapper: `/** @map triangle = toCircle(.) */
  abstract toShape(source: Shape): ShapeDto;
  /** @map area = radius */
  abstract toCircle(source: Circle): CircleDto;
  /** @map area = side */
  abstract toSquare(source: Square): SquareDto;`,
		expected: /"triangle" is not a value of 'kind' in Shape/,
	},
	{
		name: 'a field rule on a union source',
		mapper: `/** @map area = radius */
  abstract toShape(source: Shape): ShapeDto;`,
		expected: /On a union source, a rule reads @map value = method\(\.\)/,
	},
	{
		name: 'an update from a union source',
		mapper: `abstract update(target: CircleDto, source: Shape): void;`,
		expected: /An update from a union source is not supported; return the result instead/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${SHAPES}
/** @mapper */
export abstract class Mapper {
  ${mapper}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('passes constructor arguments by name and assigns the rest', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class UserDto {
  readonly label: string;
  email?: string;
  constructor(readonly id: string, public name: string, label: string, public nickname?: string) {
    this.label = label.toUpperCase();
  }
}
interface Row { id: string; name: string; label: string; email?: string; nickname?: string }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): UserDto;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const mapper = new module.Mapper();
	const result = mapper.toDto({ id: 'u1', name: 'Ada', label: 'admin', email: 'ada@x' });

	// Assert
	assert.match(
		code,
		/new UserDto\(source\["id"\], source\["name"\], source\["label"\], source\["nickname"\] != null \? source\["nickname"\] : undefined\)/,
	);
	assert.ok(result instanceof module.UserDto);
	assert.deepEqual(
		{ ...result },
		{ id: 'u1', name: 'Ada', label: 'ADMIN', email: 'ada@x', nickname: undefined },
	);
});

test('an ignored optional constructor parameter is passed as undefined', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class UserDto {
  constructor(readonly id: string, readonly note?: string) {}
}
/** @mapper */
export abstract class Mapper {
  /** @ignore note */
  abstract toDto(source: { id: string }): UserDto;
}`,
	);

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const result = new module.Mapper().toDto({ id: 'u1' });

	// Assert
	assert.deepEqual({ ...result }, { id: 'u1', note: undefined });
});

test('rejects ignoring a required constructor parameter', (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class UserDto { constructor(readonly id: string, readonly name: string) {} }
/** @mapper */
export abstract class Mapper {
  /** @ignore name */
  abstract toDto(source: { id: string; name: string }): UserDto;
}`,
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		/Field 'name' cannot be ignored: the constructor requires it/,
	);
});

test('rejects updating a readonly field', (t) => {
	// Arrange
	const f = fixture(
		t,
		`export class UserDto { constructor(readonly id: string, public name: string) {} }
/** @mapper */
export abstract class Mapper {
  abstract update(target: UserDto, source: { id: string; name: string }): void;
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /readonly and cannot be updated/);
});

test('ambient module declarations from the project are in scope', async (t) => {
	// Arrange: a stand-in for a generated client, declared in a .d.ts the tsconfig includes.
	const f = fixture(
		t,
		`import type { Row } from 'orm';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): { id: string };
}`,
	);
	writeFileSync(
		join(f.dir, 'orm.d.ts'),
		`declare module 'orm' { export interface Row { id: string; secret: string } }`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: '1', secret: 'x' }), { id: '1' });
});

for (const exactOptionalPropertyTypes of [false, true]) {
	const eopt = `EOPT=${exactOptionalPropertyTypes}`;

	test(`a converter that returns undefined leaves an optional target out (${eopt})`, async (t) => {
		// Arrange: the condition lives in the converter, which sees the whole source.
		const f = fixture(
			t,
			`interface Pet { name: string }
interface Row { id: string; hasPet: boolean; petName: string; pet: Pet | null; nick: string | null }
interface Dto { id: string; petName?: string; petLabel?: string; nick?: string; always: string | undefined }
/** @mapper */
export abstract class Mapper {
  /**
   * @map petName = petNameOf(.)
   * @map petLabel = labelOf(pet)
   * @map always = petNameOf(.)
   */
  abstract toDto(source: Row): Dto;
  /**
   * @map petName = petNameOf(.)
   * @map petLabel = labelOf(pet)
   * @map always = petNameOf(.)
   */
  abstract update(target: Dto, source: Row): void;
  petNameOf(source: Row): string | undefined { return source.hasPet ? source.petName : undefined; }
  labelOf(pet: Pet): string | undefined { return pet.name ? \`pet \${pet.name}\` : undefined; }
}`,
			{ exactOptionalPropertyTypes },
		);
		const code = generate(ts, f.project).get(f.source) ?? '';

		// Act
		const mapper = await execute(f);
		const without = mapper.toDto({ id: '1', hasPet: false, petName: '', pet: null, nick: '  ' });
		const withPet = mapper.toDto({
			id: '1',
			hasPet: true,
			petName: 'Rex',
			pet: { name: 'Rex' },
			nick: 'rex',
		});
		const dto = { ...withPet };
		mapper.update(dto, { id: '2', hasPet: false, petName: '', pet: null, nick: null });

		// Assert
		assert.match(code, /const __mappergenValue_petName = this\.petNameOf\(source\);/);
		assert.deepEqual(without, { id: '1', nick: '  ', always: undefined });
		assert.deepEqual(withPet, {
			id: '1',
			petName: 'Rex',
			petLabel: 'pet Rex',
			nick: 'rex',
			always: 'Rex',
		});
		assert.deepEqual(dto, { id: '2', always: undefined });
	});
}

test('maps a generic wrapper through a method declared for one instantiation', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Page<T> { items: T[]; total: number; next?: string }
interface Row { id: string; secret: string }
interface Dto { id: string }
/** @mapper */
export abstract class Mapper {
  abstract toPage(source: Page<Row>): Page<Dto>;
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toPage({ items: [{ id: '1', secret: 'x' }], total: 1 }), {
		items: [{ id: '1' }],
		total: 1,
	});
});

// Phase 9: patch semantics, nested targets, list updates, rules without effect.

const PATCH = `export interface UserRow { id: string; name: string; email: string | null; nickname?: string; tags: string[] }
export interface UserPatch { name?: string; email?: string | null; nickname?: string | null; tags?: string[] }`;

test('a @patch update leaves a target alone when its source is undefined and clears it on null', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${PATCH}
/** @mapper */
export abstract class Mapper {
  /**
   * @patch
   * @ignore id
   */
  abstract patch(target: UserRow, source: UserPatch): void;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const row = { id: 'u1', name: 'Ada', email: 'ada@x', nickname: 'ada', tags: ['a'] };
	mapper.patch(row, {});
	const untouched = structuredClone(row);
	mapper.patch(row, { email: null, nickname: null, tags: ['b'] });
	const cleared = structuredClone(row);
	mapper.patch(row, { name: 'Grace', nickname: 'grace' });

	// Assert
	assert.match(
		code,
		/if \(source\["name"\] !== undefined\) \{ target\["name"\] = source\["name"\]; \}/,
	);
	assert.match(
		code,
		/if \(source\["nickname"\] !== undefined\) \{ if \(source\["nickname"\] != null\) \{ target\["nickname"\] = source\["nickname"\]; \} else \{ delete target\["nickname"\]; \} \}/,
	);
	assert.deepEqual(untouched, {
		id: 'u1',
		name: 'Ada',
		email: 'ada@x',
		nickname: 'ada',
		tags: ['a'],
	});
	assert.deepEqual(cleared, { id: 'u1', name: 'Ada', email: null, tags: ['b'] });
	assert.deepEqual(row, { id: 'u1', name: 'Grace', email: null, nickname: 'grace', tags: ['b'] });
});

test('a @patch calls a converter only when the source is there, and fills a nested target in place', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { name: string; address: { city: string; zip: string }; label?: string }
interface Patch { name?: string; city?: string; zip?: string; label?: string | null }
/** @mapper */
export abstract class Mapper {
  /**
   * @patch
   * @map name = upper(name)
   * @map address.city = city
   * @map address.zip = zip
   * @map label = labelOf(label)
   */
  abstract patch(target: Row, source: Patch): void;
  upper(value: string): string { return value.toUpperCase(); }
  labelOf(value: string | null): string | undefined { return value ?? undefined; }
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const row = { name: 'ada', address: { city: 'Aarhus', zip: '8000' }, label: 'x' };
	mapper.patch(row, { city: 'Odense', zip: '5000' });

	// Assert
	assert.match(
		code,
		/if \(source\["name"\] !== undefined\) \{ target\["name"\] = this\.upper\(source\["name"\]\); \}/,
	);
	assert.match(code, /if \(source\["label"\] !== undefined\) \{ const __mappergenValue_label = /);
	assert.match(
		code,
		/if \(source\["city"\] !== undefined\) \{ target\["address"\]\["city"\] = source\["city"\]; \}/,
	);
	assert.deepEqual(row, { name: 'ada', address: { city: 'Odense', zip: '5000' }, label: 'x' });
	mapper.patch(row, { name: 'grace', label: null, city: 'Aarhus' });
	assert.deepEqual(row, { name: 'GRACE', address: { city: 'Aarhus', zip: '5000' } });
});

for (const { name, mapper, expected } of [
	{
		name: '@patch on a method that is not an update',
		mapper: `/** @patch */
  abstract toDto(source: { id: string }): { id: string };`,
		expected: /@patch applies to update methods/,
	},
	{
		name: '@patch on a list update',
		mapper: `/** @patch */
  abstract update(target: { id: string }[], source: { id: string }[]): void;`,
		expected: /@patch applies to object update methods/,
	},
	{
		name: '@patch with text after it',
		mapper: `/** @patch name */
  abstract update(target: { id: string }, source: { id: string }): void;`,
		expected: /@patch takes nothing after it/,
	},
	{
		name: 'a duplicate @patch',
		mapper: `/**
   * @patch
   * @patch
   */
  abstract update(target: { id: string }, source: { id: string }): void;`,
		expected: /Duplicate @patch/,
	},
	{
		name: 'a @default that a patch never reaches',
		mapper: `/**
   * @patch
   * @default name = "x"
   */
  abstract update(target: { name: string }, source: { name?: string }): void;`,
		expected: /@default for 'name' is never used in a patch/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`/** @mapper */
export abstract class Mapper {
  ${mapper}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a @default on a nullable source still applies in a patch', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /**
   * @patch
   * @default name = "anonymous"
   */
  abstract update(target: { name: string }, source: { name?: string | null }): void;
}`,
	);

	// Act
	const mapper = await execute(f);
	const row = { name: 'Ada' };
	mapper.update(row, {});
	assert.equal(row.name, 'Ada');
	mapper.update(row, { name: null });

	// Assert
	assert.equal(row.name, 'anonymous');
});

const NESTED_TARGETS = `export interface Row { id: string; city: string; zip: string; country?: string; street: string; ownerName: string; ownerEmail: string | null }
export interface Dto { id: string; address: { city: string; zip: string; country?: string; street: string }; owner: { name: string; email?: string } }`;

test('nested target paths build the nested object, filling the rest of its fields by name', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${NESTED_TARGETS}
/** @mapper */
export abstract class Mapper {
  /**
   * @map address.city = city
   * @map owner.name = ownerName
   * @map owner.email = ownerEmail
   */
  abstract toDto(source: Row): Dto;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const dto = mapper.toDto({
		id: 'u1',
		city: 'Aarhus',
		zip: '8000',
		street: 'Main',
		ownerName: 'Ada',
		ownerEmail: null,
	});

	// Assert
	assert.match(
		code,
		/"address": \{ "city": source\["city"\], "zip": source\["zip"\], \.\.\.\(source\["country"\] != null \? \{ "country": source\["country"\] \} : \{\}\), "street": source\["street"\], \}/,
	);
	assert.deepEqual(dto, {
		id: 'u1',
		address: { city: 'Aarhus', zip: '8000', street: 'Main' },
		owner: { name: 'Ada' },
	});
});

test('nested targets take @ignore, @default, constants, converters and deeper paths', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; city: string; lat: number; lng: number }
interface Dto { id: string; address: { city: string; country: string; note?: string; geo: { lat: string; lng: string } } }
/** @mapper */
export abstract class Mapper {
  /**
   * @map address.country = "DK"
   * @ignore address.note
   * @map address.geo.lat = toText(lat)
   * @map address.geo.lng = toText(lng)
   */
  abstract toDto(source: Row): Dto;
  toText(value: number): string { return String(value); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: 'u1', city: 'Aarhus', lat: 56.1, lng: 10.2 }), {
		id: 'u1',
		address: { city: 'Aarhus', country: 'DK', geo: { lat: '56.1', lng: '10.2' } },
	});
});

test('an update fills a nested target that is always there in place, and builds an optional one fresh', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { city: string; label: string | null; lat: number }
interface Dto { address: { city: string; label?: string; stale?: string }; geo?: { lat: number; stale?: string } }
/** @mapper */
export abstract class Mapper {
  /**
   * @map address.city = city
   * @map address.label = labelOf(label)
   * @ignore address.stale
   * @map geo.lat = lat
   * @ignore geo.stale
   */
  abstract update(target: Dto, source: Row): void;
  labelOf(value: string | null): string | undefined { return value ?? undefined; }
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const dto = { address: { city: 'Old', label: 'old', stale: 'x' }, geo: { lat: 1, stale: 'y' } };
	mapper.update(dto, { city: 'Aarhus', label: null, lat: 56 });

	// Assert
	assert.match(code, /const __mappergenValue_address_label = this\.labelOf\(source\["label"\]\);/);
	assert.match(code, /target\["address"\]\["city"\] = source\["city"\];/);
	assert.match(code, /target\["geo"\] = \{ "lat": source\["lat"\], \};/);
	assert.deepEqual(dto, { address: { city: 'Aarhus', stale: 'x' }, geo: { lat: 56 } });
});

test('an inverse mirrors a nested path both ways', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; address: { city: string } }
interface Dto { id: string; city: string }
/** @mapper */
export abstract class Mapper {
  /** @map city = address.city */
  abstract toDto(source: Row): Dto;
  /** @inverse toDto */
  abstract toRow(source: Dto): Row;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toRow({ id: 'u1', city: 'Aarhus' }), {
		id: 'u1',
		address: { city: 'Aarhus' },
	});
	assert.deepEqual(mapper.toDto({ id: 'u1', address: { city: 'Aarhus' } }), {
		id: 'u1',
		city: 'Aarhus',
	});
});

for (const { name, mapper, expected } of [
	{
		name: 'a nested path into a class target',
		mapper: `class Address { city = ''; }
/** @mapper */
export abstract class Mapper {
  /** @map address.city = city */
  abstract toDto(source: { city: string }): { address: Address };
}`,
		expected:
			/Nested target 'address' is a class; build it with a method, as @map address = method\(\.\)/,
	},
	{
		name: 'a rule on a field together with rules for its fields',
		mapper: `/** @mapper */
export abstract class Mapper {
  /**
   * @map address = toAddress(city)
   * @map address.zip = zip
   */
  abstract toDto(source: { city: string; zip: string }): { address: { city: string; zip: string } };
  toAddress(city: string): { city: string; zip: string } { return { city, zip: '' }; }
}`,
		expected: /Field 'address' has a rule of its own and rules for its fields; keep one/,
	},
	{
		name: 'an unknown nested field',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map address.town = city */
  abstract toDto(source: { city: string; zip: string }): { address: { city: string; zip: string } };
}`,
		expected: /Unknown target field 'address\.town'/,
	},
	{
		name: 'an unmapped nested field',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map address.city = city */
  abstract toDto(source: { city: string }): { address: { city: string; zip: string } };
}`,
		expected:
			/Unmapped target 'address\.zip': source field 'zip' is missing\. Add @map address\.zip = sourceField/,
	},
	{
		name: 'a nested field both mapped and ignored',
		mapper: `/** @mapper */
export abstract class Mapper {
  /**
   * @map address.city = city
   * @ignore address.city
   */
  abstract toDto(source: { city: string }): { address: { city?: string } };
}`,
		expected: /Field 'address\.city' is both mapped and ignored/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(t, mapper);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('an update between arrays replaces the contents and keeps the array', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; firstName: string }
interface Dto { id: string; name: string }
/** @mapper */
export abstract class Mapper {
  /** @map name = firstName */
  abstract toDto(source: Row): Dto;
  abstract update(target: Dto[], source: Row[]): void;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const list: unknown[] = [{ id: 'old', name: 'Old' }];
	const held = list;
	mapper.update(list, [
		{ id: 'u1', firstName: 'Ada' },
		{ id: 'u2', firstName: 'Grace' },
	]);

	// Assert
	assert.match(code, /target\.length = 0;/);
	assert.equal(list, held);
	assert.deepEqual(list, [
		{ id: 'u1', name: 'Ada' },
		{ id: 'u2', name: 'Grace' },
	]);
	mapper.update(list, []);
	assert.deepEqual(list, []);
});

for (const { name, mapper, expected } of [
	{
		name: 'a rule that renames a field to itself',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map id = id */
  abstract toDto(source: { id: string }): { id: string };
}`,
		expected: /'id = id' changes nothing: a field of the same name is copied without a rule/,
	},
	{
		name: 'a value rule that maps a value to itself',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map A = A */
  abstract toStatus(source: 'A' | 'B'): 'A' | 'B';
}`,
		expected: /'"A" = "A"' changes nothing: a value of the same name maps on its own/,
	},
	{
		name: 'a flattening no target reads from',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map . = owner */
  abstract toDto(source: { id: string; owner: { name: string } }): { id: string };
}`,
		expected: /'\. = owner' flattens nothing: no target field is filled from it/,
	},
	{
		name: 'an inverse of a method without renames',
		mapper: `/** @mapper */
export abstract class Mapper {
  /** @map kind = "user" */
  abstract toDto(source: { id: string }): { id: string; kind: string };
  /** @inverse toDto */
  abstract toRow(source: { id: string; kind: string }): { id: string };
}`,
		expected: /'@inverse toDto' changes nothing: 'toDto' has no renames to read the other way/,
	},
] as const) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(t, mapper);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a same-name rule is allowed when a flattened source competes for the field', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { id: string; owner: { id: string; name: string } }
interface Dto { id: string; name: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map . = owner
   * @map id = id
   */
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: 'r1', owner: { id: 'o1', name: 'Ada' } }), {
		id: 'r1',
		name: 'Ada',
	});
});

test('a type pair nothing maps suggests the converter to write', (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Row { createdAt: Date; amount: bigint; tags: string[] }
interface Dto { createdAt: string; amount: number; tags: number[] }
/** @mapper */
export abstract class Mapper { abstract toDto(source: Row): Dto; }`,
	);

	// Act
	let message = '';
	try {
		generate(ts, f.project);
	} catch (error) {
		message = String(error);
	}

	// Assert
	assert.match(
		message,
		/Field 'createdAt': nothing maps Date to string\. Add a converter such as dateToString\(value: Date\): string to the mapper, or a mapping method, or name one with @map createdAt = method\(createdAt\)/,
	);
	assert.match(message, /Add a converter such as bigintToNumber\(value: bigint\): number/);
	assert.match(
		message,
		/Field 'tags': nothing maps string\[\] to number\[\]\. Add a converter such as stringToNumber\(value: string\): number/,
	);
});

test('a recursive type maps through the method for its own children', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Node { id: string; secret: string; children: Node[] }
interface NodeDto { id: string; children: NodeDto[] }
/** @mapper */
export abstract class Mapper { abstract toDto(source: Node): NodeDto; }`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(
		mapper.toDto({
			id: 'root',
			secret: 'x',
			children: [{ id: 'a', secret: 'y', children: [{ id: 'b', secret: 'z', children: [] }] }],
		}),
		{ id: 'root', children: [{ id: 'a', children: [{ id: 'b', children: [] }] }] },
	);
});

const MATRIX = `export class Label { constructor(public text: string, public note?: string) {} }
export interface Address { city: string; zip?: string }
export interface Row { id: string; pair: [string, number]; scores: Record<string, number>; city: string; zip?: string; tags: string[]; note: string | null; label: { text: string; note: string | null } }
export interface Dto { id: string; pair: [string, number]; scores: Record<string, number>; address: Address; tags: string[]; note?: string; label: Label }
/** @mapper */
export abstract class Mapper {
  /**
   * @map address.city = city
   * @map address.zip = zip
   */
  abstract toDto(source: Row): Dto;
  abstract toLabel(source: { text: string; note: string | null }): Label;
  /**
   * @map address.city = city
   * @map address.zip = zip
   */
  abstract update(target: Dto, source: Row): void;
}`;

for (const [name, options] of Object.entries({
	noUncheckedIndexedAccess: { noUncheckedIndexedAccess: true },
	useDefineForClassFields_off: { useDefineForClassFields: false },
	exactOptionalPropertyTypes: { exactOptionalPropertyTypes: true },
	isolatedModules_verbatim: { isolatedModules: true, verbatimModuleSyntax: true },
	strict_off_nullchecks_on: { strict: false, strictNullChecks: true },
	ES2020: { target: 'ES2020' },
})) {
	test(`generated code typechecks and runs under ${name}`, async (t) => {
		// Arrange
		const f = fixture(t, MATRIX, options);

		// Act
		const mapper = await execute(f);
		const dto = mapper.toDto({
			id: 'u1',
			pair: ['a', 1],
			scores: { x: 1 },
			city: 'Aarhus',
			tags: ['t'],
			note: null,
			label: { text: 'L1', note: 'n1' },
		});
		assert.deepEqual(
			{ ...dto, label: { ...dto.label } },
			{
				id: 'u1',
				pair: ['a', 1],
				scores: { x: 1 },
				address: { city: 'Aarhus' },
				tags: ['t'],
				label: { text: 'L1', note: 'n1' },
			},
		);
		mapper.update(dto, {
			id: 'u2',
			pair: ['b', 2],
			scores: { y: 2 },
			city: 'Odense',
			zip: '5000',
			tags: [],
			note: 'n',
			label: { text: 'L2', note: 'n2' },
		});

		// Assert
		assert.ok(dto.label instanceof mapper.constructor === false);
		assert.deepEqual(
			{ ...dto, label: { ...dto.label } },
			{
				id: 'u2',
				pair: ['b', 2],
				scores: { y: 2 },
				address: { city: 'Odense', zip: '5000' },
				tags: [],
				note: 'n',
				label: { text: 'L2', note: 'n2' },
			},
		);
	});
}

test('Set, Map and record values are mapped in loops through helpers declared once per file', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface UserRow { id: string; secret: string }
interface UserDto { id: string }
interface Row { ids: Set<string>; users: Record<string, UserRow>; byId: Map<number, UserRow>; counts: { [key: number]: number } }
interface Dto { ids: Set<string>; users: Record<string, UserDto>; byId: Map<number, UserDto>; counts: { [key: number]: number } }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
  abstract toOther(source: { users: Record<string, UserRow> }): { users: Record<string, UserDto> };
  abstract toUser(source: UserRow): UserDto;
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const user = { id: 'u1', secret: 'x' };
	const dto = mapper.toDto({
		ids: new Set(['a']),
		users: { ada: user },
		byId: new Map([[1, user]]),
		counts: { 1: 2 },
	});

	// Assert
	assert.match(
		code,
		/__mappergenRecord\(source\["users"\], \(__mappergenItem0\) => this\.toUser\(__mappergenItem0\)\)/,
	);
	assert.match(code, /__mappergenMap\(source\["byId"\], /);
	assert.equal(code.match(/function __mappergenRecord/g)?.length, 1);
	assert.doesNotMatch(code, /__mappergenSet\(|Array\.from|Object\.fromEntries/);
	assert.deepEqual(dto, {
		ids: new Set(['a']),
		users: { ada: { id: 'u1' } },
		byId: new Map([[1, { id: 'u1' }]]),
		counts: { 1: 2 },
	});
});

const PARAMETERS = `export interface Org { id: string; name: string; intakeOpen: boolean }
export interface Link { token: string; organisationId: string }
export interface Dim { id: string; name: string; secret: string }
export interface Ref { id: string; name: string }
export interface Status { open: boolean; linkToken?: string; externalDimensionIds: string[] }
export interface Options { dimensions: Ref[]; currencies: string[] }
export interface Token { accessToken: string }
export interface Count { count: number }`;

test('a parameter of any type is a source: a scalar or array by its name, a nullable object by its fields', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${PARAMETERS}
/** @mapper */
export abstract class Mapper {
  /**
   * @map open = org.intakeOpen
   * @map linkToken = link.token
   * @map externalDimensionIds = toIds(dimensions)
   */
  abstract toStatus(org: Org, link: Link | null, dimensions: Dim[]): Status;
  abstract toOptions(dimensions: Dim[], currencies: string[]): Options;
  abstract toToken(accessToken: string): Token;
  /** @map count = countOf(dimensions) */
  abstract toCount(dimensions: Dim[]): Count;
  abstract toReference(source: Dim): Ref;
  protected toIds(value: Dim[]): string[] { return value.map((dim) => dim.id); }
  protected countOf(value: Dim[]): number { return value.length; }
}`,
	);
	const code = generate(ts, f.project).get(f.source) ?? '';

	// Act
	const mapper = await execute(f);
	const org = { id: 'o1', name: 'Acme', intakeOpen: true };
	const dims = [{ id: 'd1', name: 'Travel', secret: 'x' }];
	const currencies = ['DKK', 'EUR'];
	const options = mapper.toOptions(dims, currencies);

	// Assert
	assert.match(code, /toToken\(accessToken: string\): Token/);
	assert.match(code, /link\?\.\["token"\]/);
	assert.deepEqual(mapper.toStatus(org, { token: 't1', organisationId: 'o1' }, dims), {
		open: true,
		linkToken: 't1',
		externalDimensionIds: ['d1'],
	});
	assert.deepEqual(mapper.toStatus(org, null, []), { open: true, externalDimensionIds: [] });
	assert.deepEqual(options, {
		dimensions: [{ id: 'd1', name: 'Travel' }],
		currencies: ['DKK', 'EUR'],
	});
	assert.notEqual(options.currencies, currencies);
	assert.deepEqual(mapper.toToken('jwt'), { accessToken: 'jwt' });
	assert.deepEqual(mapper.toCount(dims), { count: 1 });
});

test('a parameter named like a target fills it whole, ahead of a field of that name', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface User { id: string; name: string; memberships: { role: string }[] }
interface Membership { orgId: string; role: string }
interface Summary { orgId: string }
interface AuthUser { id: string; name: string; memberships: Summary[]; activeOrgId: string | null }
/** @mapper */
export abstract class Mapper {
  abstract toAuthUser(user: User, memberships: Membership[], activeOrgId: string | null): AuthUser;
  abstract toSummary(source: Membership): Summary;
}`,
	);

	// Act
	const mapper = await execute(f);
	const user = { id: 'u1', name: 'Ada', memberships: [{ role: 'shadow' }] };

	// Assert
	assert.deepEqual(mapper.toAuthUser(user, [{ orgId: 'o1', role: 'admin' }], null), {
		id: 'u1',
		name: 'Ada',
		memberships: [{ orgId: 'o1' }],
		activeOrgId: null,
	});
});

for (const { name, method, expected } of [
	{
		name: 'a rule naming a parameter for the target of its name',
		method: `/** @map accessToken = accessToken */
  abstract toToken(accessToken: string): Token;`,
		expected: /'accessToken = accessToken' changes nothing/,
	},
	{
		name: 'a list target from several parameters',
		method: 'abstract toReferences(dimensions: Dim[], currencies: string[]): Ref[];',
		expected: /A list mapping method takes one source parameter/,
	},
	{
		name: 'a target no parameter fills',
		method: 'abstract toToken(token: string): Token;',
		expected: /Unmapped target 'accessToken': source field 'accessToken' is missing/,
	},
]) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${PARAMETERS}
/** @mapper */
export abstract class Mapper {
  ${method}
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a field of the very same declared type passes through as it is', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export interface Address { street: string; city: string }
export interface Row { id: string; address: Address; previous: Address | null; tags: Address[] }
export interface Dto { id: string; address: Address; previous?: Address; tags: Address[] }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act
	const mapper = await execute(f);
	const row = {
		id: 'r1',
		address: { street: 'Main', city: 'Aarhus' },
		previous: null,
		tags: [{ street: 'Side', city: 'Odense' }],
	};
	const dto = mapper.toDto(row);

	// Assert
	assert.equal(dto.address, row.address);
	assert.ok(!('previous' in dto));
	assert.deepEqual(dto.tags, row.tags);
	assert.notEqual(dto.tags, row.tags);
	assert.equal(dto.tags[0], row.tags[0]);
});

test('a look-alike of another declared type is still not copied', (t) => {
	// Arrange
	const f = fixture(
		t,
		`interface Address { street: string; city: string }
interface Place { street: string; city: string }
interface Row { address: Address }
interface Dto { address: Place }
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act & Assert
	assert.throws(() => generate(ts, f.project), /nothing maps Address to Place/);
});

const CLASS_RULES = `export interface Row { id: string; intakeLinkId: string | null; amount: number; owner: { phone: string | null } | null }
export interface Dto { id: string; external: boolean; amount: number }
export interface Detail { id: string; external: boolean; amount: number; ownerPhone: string }
export interface Track { id: string; amount: number }
export interface Plain { id: string; external?: boolean }`;

test('rules on the mapper apply to every method whose target has the field; the method overrides', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${CLASS_RULES}
/**
 * @mapper
 * @map external = isSet(intakeLinkId)
 * @map amount = double(amount)
 * @default ownerPhone = "unknown"
 */
export abstract class Mapper {
  abstract toDto(source: Row): Dto;
  /**
   * @map ownerPhone = owner.phone
   * @map amount = amount
   */
  abstract toDetail(source: Row): Detail;
  abstract toTrack(source: Row): Track;
  /** @ignore external */
  abstract toPlain(source: Row): Plain;
  protected isSet(value: Row['intakeLinkId']): boolean { return value !== null; }
  protected double(value: number): number { return value * 2; }
}`,
	);

	// Act
	const mapper = await execute(f);
	const row = { id: 'r1', intakeLinkId: 'link', amount: 10, owner: null };

	// Assert
	assert.deepEqual(mapper.toDto(row), { id: 'r1', external: true, amount: 20 });
	assert.deepEqual(mapper.toDetail(row), {
		id: 'r1',
		external: true,
		amount: 10,
		ownerPhone: 'unknown',
	});
	assert.deepEqual(mapper.toTrack(row), { id: 'r1', amount: 20 });
	assert.deepEqual(mapper.toPlain(row), { id: 'r1' });
});

for (const { name, mapper, expected } of [
	{
		name: 'a method rule that repeats a rule on the mapper',
		mapper: `/**
 * @mapper
 * @map external = isSet(intakeLinkId)
 */
export abstract class Mapper {
  /** @map external = isSet(intakeLinkId) */
  abstract toDto(source: Row): Dto;
  protected isSet(value: Row['intakeLinkId']): boolean { return value !== null; }
}`,
		expected: /'external = isSet\(intakeLinkId\)' is already a rule on the mapper/,
	},
	{
		name: 'a rule on the mapper that no method has a target for',
		mapper: `/**
 * @mapper
 * @map external = isSet(intakeLinkId)
 */
export abstract class Mapper {
  abstract toTrack(source: Row): Track;
  protected isSet(value: Row['intakeLinkId']): boolean { return value !== null; }
}`,
		expected:
			/'external = isSet\(intakeLinkId\)' changes nothing: no mapping method has a target 'external'/,
	},
	{
		name: '@inverse on the mapper',
		mapper: `/**
 * @mapper
 * @inverse toDto
 */
export abstract class Mapper {
  abstract toTrack(source: Row): Track;
}`,
		expected: /@inverse belongs on a mapping method/,
	},
	{
		name: 'a flattening rule on the mapper',
		mapper: `/**
 * @mapper
 * @map . = owner
 */
export abstract class Mapper {
  abstract toTrack(source: Row): Track;
}`,
		expected:
			/'@map \. = owner' belongs on a mapping method; a rule on the mapper names a target field/,
	},
	{
		name: "a rule on the mapper whose source does not fit a method's target",
		mapper: `/**
 * @mapper
 * @map amount = isSet(intakeLinkId)
 */
export abstract class Mapper {
  abstract toTrack(source: Row): Track;
  protected isSet(value: Row['intakeLinkId']): boolean { return value !== null; }
}`,
		expected: /Converter 'isSet' cannot produce target 'amount'/,
	},
]) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(t, `${CLASS_RULES}\n${mapper}`);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

const ARGUMENTS = `export interface Row { id: string; currency: string; rate: number | null; rateDate: Date | null; note: string }
export interface Rate { currency: string; rate: number; rateDate: Date }
export interface Dto { id: string; reference?: Rate; label: string }`;

test('a rule hands a method several arguments; an empty one the method does not take leaves an optional target out', async (t) => {
	// Arrange
	const f = mappers(t, {
		'Mapper.ts': `import { getMapper } from 'mappergen';
${ARGUMENTS}
/** @mapper */
export abstract class Mapper {
  /**
   * @map reference = RateMapping.toRate(currency, rate, rateDate)
   * @map label = describe(., note)
   */
  abstract toDto(source: Row): Dto;
  protected describe(row: Row, note: string): string { return \`\${row.id}:\${note}\`; }
}
/** @mapper */
export abstract class RateMapping {
  abstract toRate(currency: string, rate: number, rateDate: Date): Rate;
}
export const mapper = getMapper(Mapper);`,
	});
	const rateDate = new Date('2026-12-21');

	// Act
	const module = await executeFile(f, 'Mapper.js');
	const full = module.mapper.toDto({ id: 'r1', currency: 'DKK', rate: 7.46, rateDate, note: 'n' });
	const bare = module.mapper.toDto({ id: 'r2', currency: 'DKK', rate: null, rateDate, note: 'n' });

	// Assert
	assert.deepEqual(full, {
		id: 'r1',
		reference: { currency: 'DKK', rate: 7.46, rateDate },
		label: 'r1:n',
	});
	assert.deepEqual(bare, { id: 'r2', label: 'r2:n' });
});

test('a method with several arguments fills a target that allows null, and @default steps in for an empty argument', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ARGUMENTS}
export interface Labelled { id: string; code: string | null; label: string }
/** @mapper */
export abstract class Mapper {
  /**
   * @map code = join(currency, rate)
   * @map label = join(id, rate)
   * @default label = "none"
   */
  abstract toLabelled(source: Row): Labelled;
  protected join(left: string, right: number): string { return \`\${left}/\${right}\`; }
}`,
	);

	// Act
	const mapper = await execute(f);
	const row = { id: 'r1', currency: 'DKK', rate: null, rateDate: null, note: '' };

	// Assert
	assert.deepEqual(mapper.toLabelled({ ...row, rate: 2 }), {
		id: 'r1',
		code: 'DKK/2',
		label: 'r1/2',
	});
	assert.deepEqual(mapper.toLabelled(row), { id: 'r1', code: null, label: 'none' });
});

for (const { name, rules, expected } of [
	{
		name: 'fewer arguments than the method takes',
		rules: '@map label = describe(.)',
		expected:
			/Converter 'describe' takes 2 parameters; the rule gives one\. Name each argument, as @map label = describe\(\., \.\.\.\)/,
	},
	{
		name: 'more arguments than the method takes',
		rules: '@map label = describe(., note, id)',
		expected: /Converter 'describe' takes 2 parameters; the rule gives 3/,
	},
	{
		name: 'an argument the parameter cannot take',
		rules: '@map label = describe(., rate)',
		expected:
			/Converter 'describe' cannot accept field 'rate' \(number \| null\) as argument 2 \(string\)/,
	},
	{
		name: 'an empty argument when the target has to have a value',
		rules: '@map label = describe(., maybe)',
		expected:
			/Field 'label': 'describe' is not called when field 'maybe' is empty; make the target optional/,
	},
]) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = fixture(
			t,
			`${ARGUMENTS}
/** @mapper */
export abstract class Mapper {
  /**
   * @ignore reference
   * ${rules}
   */
  abstract toDto(source: Row & { maybe: string | null }): Dto;
  protected describe(row: Row, note: string): string { return \`\${row.id}:\${note}\`; }
}`,
		);

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('rejects several arguments on the element rule of a list mapping method', (t) => {
	// Arrange
	const f = fixture(
		t,
		`${ARGUMENTS}
/** @mapper */
export abstract class Mapper {
  /** @map . = toDto(., note) */
  abstract toDtos(source: Row[]): Dto[];
  /** @ignore reference */
  abstract toDto(source: Row): Dto;
}`,
	);

	// Act & Assert
	assert.throws(
		() => generate(ts, f.project),
		/A list mapping method maps elements, not fields: write @map \. = mappingMethod\(\.\)/,
	);
});

test('an inverse method mirrors a rename written on the mapper', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`export interface Place { id: string; address: { city: string } }
export interface PlaceDto { id: string; city: string }
/**
 * @mapper
 * @map city = address.city
 */
export abstract class Mapper {
  abstract toDto(source: Place): PlaceDto;
  /** @inverse toDto */
  abstract toPlace(source: PlaceDto): Place;
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: 'p1', address: { city: 'Aarhus' } }), {
		id: 'p1',
		city: 'Aarhus',
	});
	assert.deepEqual(mapper.toPlace({ id: 'p1', city: 'Aarhus' }), {
		id: 'p1',
		address: { city: 'Aarhus' },
	});
});

const SHARED = `import { getMapper } from 'mappergen';
export class Decimal { constructor(readonly text: string) {} }
export interface Row { id: string; amount: Decimal; createdAt: Date }
export interface Dto { id: string; amount: number; stamp: string; version: string }
/** @mapper */
export abstract class SharedMapping {
  abstract toTag(source: { id: string }): { id: string };
  decimalToNumber(value: Decimal): number { return Number(value.text); }
  stampOf(value: Date): string { return value.toISOString(); }
}`;

test('a public converter on another mapper is named like a mapping method; a method taking nothing is named with ()', async (t) => {
	// Arrange
	const f = mappers(t, {
		'Mapper.ts': `${SHARED}
/** @mapper */
export abstract class RowMapping {
  /**
   * @map amount = SharedMapping.decimalToNumber(amount)
   * @map stamp = SharedMapping.stampOf(createdAt)
   * @map version = apiVersion()
   */
  abstract toDto(source: Row): Dto;
  protected apiVersion(): string { return 'v1'; }
}
export const rows = getMapper(RowMapping);`,
	});
	const createdAt = new Date('2026-12-21T00:00:00.000Z');

	// Act
	const module = await executeFile(f, 'Mapper.js');

	// Assert
	assert.deepEqual(module.rows.toDto({ id: 'r1', amount: new module.Decimal('2.5'), createdAt }), {
		id: 'r1',
		amount: 2.5,
		stamp: '2026-12-21T00:00:00.000Z',
		version: 'v1',
	});
});

for (const { name, mapper, expected } of [
	{
		name: 'a protected converter named on another mapper',
		mapper: `/** @mapper */
export abstract class RowMapping {
  /** @map stamp = SharedMapping.hidden(createdAt) */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'stamp'>;
}
/** @mapper */
export abstract class OtherMapping {
  abstract toTag(source: { id: string }): { id: string };
  protected hidden(value: Date): string { return value.toISOString(); }
}`.replace('SharedMapping.hidden', 'OtherMapping.hidden'),
		expected:
			/'OtherMapping.hidden' is a converter on another mapper; a public instance method without type parameters can be called from here/,
	},
	{
		name: 'a method taking nothing given the source',
		mapper: `/** @mapper */
export abstract class RowMapping {
  /** @map version = apiVersion(.) */
  abstract toDto(source: { id: string }): { id: string; version: string };
  protected apiVersion(): string { return 'v1'; }
}`,
		expected: /Converter 'apiVersion' takes 0 parameters; the rule gives one/,
	},
	{
		name: 'a method taking one value given none',
		mapper: `/** @mapper */
export abstract class RowMapping {
  /** @map stamp = stampOf() */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'stamp'>;
  protected stampOf(value: Date): string { return value.toISOString(); }
}`,
		expected: /Converter 'stampOf' takes 1 parameters; the rule gives none/,
	},
	{
		name: 'a protected converter nothing reaches',
		mapper: `/** @mapper */
export abstract class RowMapping {
  abstract toDto(source: { id: string }): { id: string };
  protected unused(value: Date): string { return value.toISOString(); }
}`,
		expected:
			/Converter 'unused' is never used: no rule names it and no field has its types\. Remove it, or name it with @map target = unused\(source\)/,
	},
]) {
	test(`rejects ${name}`, (t) => {
		// Arrange
		const f = mappers(t, { 'Mapper.ts': `${SHARED}\n${mapper}` });

		// Act & Assert
		assert.throws(() => generate(ts, f.project), expected);
	});
}

test('a protected converter called from another converter is in use', async (t) => {
	// Arrange
	const f = fixture(
		t,
		`/** @mapper */
export abstract class Mapper {
  /** @map label = describe(.) */
  abstract toDto(source: { id: string }): { id: string; label: string };
  protected describe(row: { id: string }): string { return this.upper(row.id); }
  protected upper(value: string): string { return value.toUpperCase(); }
}`,
	);

	// Act
	const mapper = await execute(f);

	// Assert
	assert.deepEqual(mapper.toDto({ id: 'a' }), { id: 'a', label: 'A' });
});
