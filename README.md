# MapperGen

[![CI](https://github.com/Hoegsgaard/mappergen/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hoegsgaard/mappergen/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/mappergen)](https://www.npmjs.com/package/mappergen)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Generate type-checked object mappings from TypeScript method signatures.
Declare the mapping as an abstract method; matching fields are mapped automatically,
and one `@map` line covers each exception. No runtime reflection, framework or ORM
required.

Made for the TypeScript backend that turns database rows into DTOs and request
bodies back into rows, with Prisma or any other ORM, in NestJS, TS:ED or plain Node,
and wants that code checked at build time instead of written by hand.

```ts
interface SensorRow {
	id: string;
	sensorName: string;
	internalNote: string;
}
interface SensorDto {
	id: string;
	name: string;
}

/** @mapper */
export abstract class SensorMapping {
	/** @map name = sensorName */
	abstract toDto(source: SensorRow): SensorDto;
}
```

`id` is copied, `sensorName` becomes `name`, and `internalNote` is left out. Add a
target field that cannot be mapped and the build fails.

- **No hand-written assignments.** Matching fields are mapped from the signature;
  rules cover only the exceptions.
- **Mapping is checked at build time.** Unmapped target fields, incompatible types
  and malformed rules stop the build with a source location, all at once.
- **No generated files to manage.** Implementations are produced in memory during the
  build.
- **Your models stay yours.** No MapperGen annotations, base classes or decorators on
  them.
- **Nested objects and lists are checked too**, field by field, when mapped with
  another mapping method.
- **Plain objects or real class instances**, with constructors and prototypes intact.

MapperGen checks the mapping, not your data. A converter's own logic is yours to get
right: `Number(value)` can still return `NaN`.

## Quick start

Requires Node.js `^22.12.0 || ^24.0.0 || ^26.0.0` and TypeScript with `strictNullChecks`
enabled. The build can be Vite, Vitest, esbuild, Rollup, webpack, Rspack or plain `tsc`;
development can run on tsx, ts-node-dev or Node's own TypeScript support.

### 1. Install

```sh
npm install --save-dev mappergen
```

### 2. Configure the build

Enable the plugin in `vite.config.ts`:

```ts
import { defineConfig } from 'vite';
import { mapperGen } from 'mappergen/vite';

export default defineConfig({
	plugins: [mapperGen()],
});
```

MapperGen reads your `tsconfig.json` and finds the files that declare a `@mapper`.
Only those files and what they import are analyzed. If your root `tsconfig.json`
only references other configs, as several Vite templates do, point the plugin at the
one that includes your source: `mapperGen({ project: 'tsconfig.app.json' })`.

The same plugin comes as `mappergen/esbuild`, `mappergen/rollup`, `mappergen/webpack`
and `mappergen/rspack`. A build on plain `tsc` runs `mappergen --emit` after it, and a
process started with tsx, ts-node-dev or `node` itself adds `--import mappergen/register`.
[Build integration](https://github.com/Hoegsgaard/mappergen/blob/main/docs/build-integration.md)
shows each.

For errors, completion and rename inside rules while you type, add the
[editor plugin](https://github.com/Hoegsgaard/mappergen/blob/main/docs/editor-support.md)
to the tsconfig: `"plugins": [{ "name": "mappergen/language-service" }]`.

### 3. Write a mapper

Create `src/mappers/SensorMapping.ts`:

```ts
import { getMapper } from 'mappergen';

interface SensorRow {
	id: string;
	sensorName: string;
	reading: string;
	internalNote: string;
}
export class SensorDto {
	id!: string;
	name!: string;
	reading!: number;
}

/** @mapper */
export abstract class SensorMapping {
	/**
	 * @map name = sensorName
	 * @map reading = toNumber(reading)
	 */
	abstract toDto(source: SensorRow): SensorDto;

	protected toNumber(value: string): number {
		return Number(value);
	}
}

export const sensorMapping = getMapper(SensorMapping);
```

### 4. Use it

```ts
import { SensorDto, sensorMapping } from './mappers/SensorMapping.js';

const dto = sensorMapping.toDto({
	id: 'sensor-1',
	sensorName: 'Outdoor',
	reading: '21.5',
	internalNote: 'Private',
});
// SensorDto { id: 'sensor-1', name: 'Outdoor', reading: 21.5 }
console.log(dto instanceof SensorDto); // true
```

Run your normal development or build command. To check mappings without a build:

```sh
npx mappergen --validate
```

## Rules at a glance

Most fields need no rule. A field with the same name is copied, or, when the types
differ, mapped by the one method on the mapper whose types fit. A rule is one `@map`
line on the mapping method, read as "target gets source":

| Rule                                  | Behavior                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Same field name, same type            | Copy the value; the very same declared object type passes through as it is.                             |
| Null/undefined mismatch               | Bridge it automatically when the underlying types match.                                                |
| Same field name, different type       | Call the one method whose parameter and result fit, on this or any mapper.                              |
| `@map target = source`                | Take another source field, or a path into one: `@map city = address.city`.                              |
| `@map address.city = source`          | Fill a nested target: `address` is built from the rules on its fields.                                  |
| `@map target = method(source)`        | Name the method yourself: a converter or a mapping method.                                              |
| `@map target = Mapper.method(source)` | Same, with a mapping method on another mapper. No import needed.                                        |
| `@map target = method(.)`             | Map the field from the whole source.                                                                    |
| `@map target = method(a, b)`          | Give the method several sources, each a path or `.`.                                                    |
| `@map target = method()`              | Fill the target from a method that takes nothing.                                                       |
| `@map target = "constant"`            | Set a target to a string, number, boolean or `null`.                                                    |
| `@default target = "value"`           | What an empty source value becomes, instead of what the target type says.                               |
| `@map . = source`                     | Flatten: fill target fields from this nested source before the source itself.                           |
| `toDto(row: Row, viewer: Viewer)`     | Several sources, of any type: `@map role = viewer.role`, or a parameter named like a target.            |
| `@map . = method(.)`                  | On a list mapping method: name the method for each element.                                             |
| `@ignore target`                      | Leave an optional target out on purpose.                                                                |
| `@ignore *`                           | Leave out every target without a source that can do without one.                                        |
| `@map Done = COMPLETED`               | On a method between two literal unions: map one value to another.                                       |
| `@map circle = method(.)`             | On a method from a union: name the method for the member whose kind is that.                            |
| `@inverse toDto`                      | Reuse a sibling method's renames the other way round.                                                   |
| `update(target, source): void`        | Assign into an existing object, or refill an array, instead of creating one.                            |
| `@patch`                              | On an update: an undefined source leaves the field alone, `null` clears it.                             |
| Rule on the mapper                    | A `@map`, `@default` or `@ignore` next to `@mapper` applies to every method whose target has the field. |
| `toDto(row, viewer)`                  | Several sources; point at one with `@map role = viewer.role`.                                           |
| Source-only field                     | Exclude it from the result.                                                                             |

A method is matched by its types: an abstract method is a **mapping method**, whose
body is generated and checked field by field; a concrete method is a **converter**,
your code. When several methods fit a field, the build asks you to name one.

## Nested objects and lists

A nested object or an array of objects is mapped with another mapping method, so
the nested mapping is generated and checked too, rather than copied by reference.
Say `SensorRow` also has a `placement` object and a list of `observers`:

```ts
/** @mapper */
export abstract class SensorMapping {
	abstract toDto(source: SensorRow): SensorDto;

	abstract toDtos(source: readonly SensorRow[]): SensorDto[];

	abstract toPlacement(source: PlacementRow): PlacementDto;
}
```

No rules at all. `placement` is mapped by `toPlacement`, the one method that takes a
`PlacementRow` and gives a `PlacementDto`. `observers` is an array of `UserRow`, mapped
by `UserMapping.toDto` on _another_ mapper in the project, with no import needed, so
that method runs for each element. Add a field to `PlacementDto` that cannot be
mapped and the build fails, instead of quietly producing `undefined`.

`toDtos` has an array on both sides, which makes it a list mapping method: it maps a
whole list the way a database query hands it to you, element by element through
`toDto`.

See the [mapping rules reference](https://github.com/Hoegsgaard/mappergen/blob/main/docs/mapping-rules.md)
for recursion, nullable elements, `null`/`undefined` handling and class targets.

## What MapperGen does not do

Some of these are deliberate design choices:

- **Nested objects need a mapping method.** A nested object or an array of objects
  is never copied by reference; a mapping method with its types has to exist, so the
  nested mapping is generated and checked field by field.
- **Mappers, sources and targets have to be concrete.** A mapper is a declaration
  rather than a base class, a whole source or target must be an object shape, a
  collection or a discriminated union of shapes, and a target class's constructor
  takes its fields by name. The
  [reference](https://github.com/Hoegsgaard/mappergen/blob/main/docs/mapping-rules.md)
  has the exact rules.

Others are simply not supported yet, and may change:

- Tuples with optional or rest elements, and tuples as the whole source or target.
- TypeScript `enum` declarations in value mappings and as union discriminants.
- TypeScript project references.

Both lists are enforced by the build, so you will hear about it rather than get a
silently wrong result. For a workaround today, a converter is the escape hatch:
MapperGen checks the converter's types but does not look inside it. A JSON column
typed `any` goes through a converter that takes `unknown`.

## Documentation

- [Mapping rules reference](https://github.com/Hoegsgaard/mappergen/blob/main/docs/mapping-rules.md): every rule, with nested objects, collections, nullability, class targets, update, inverse and union mappings.
- [Build integration](https://github.com/Hoegsgaard/mappergen/blob/main/docs/build-integration.md): every bundler, plain `tsc`, tsx and ts-node-dev, CommonJS, supported Node and TypeScript versions.
- [Editor support](https://github.com/Hoegsgaard/mappergen/blob/main/docs/editor-support.md): the language service plugin.
- [Troubleshooting](https://github.com/Hoegsgaard/mappergen/blob/main/docs/troubleshooting.md): build errors and what to change.
- The [documentation index](https://github.com/Hoegsgaard/mappergen/blob/main/docs/README.md) lists everything.
- [Changelog](https://github.com/Hoegsgaard/mappergen/blob/main/CHANGELOG.md): what is new in
  each version, and what an upgrade requires.

## Examples

- [Plain Node](https://github.com/Hoegsgaard/mappergen/tree/main/examples/basic): the
  [basic mapper](https://github.com/Hoegsgaard/mappergen/blob/main/examples/basic/SensorMapping.ts),
  the [mapper it calls](https://github.com/Hoegsgaard/mappergen/blob/main/examples/basic/UserMapping.ts)
  and their [usage](https://github.com/Hoegsgaard/mappergen/blob/main/examples/basic/main.ts):
  null bridging, arrays, a class target, a list mapping method and calls across mappers.
- [Prisma with TS:ED](https://github.com/Hoegsgaard/mappergen/tree/main/examples/prisma-tsed):
  rows to decorated models, a Prisma enum to API values, an update, and an API input to
  a Prisma create input.
- [NestJS](https://github.com/Hoegsgaard/mappergen/tree/main/examples/nest): the mapper
  as a provider.

In a repository checkout, `npm ci` followed by `npm run check` typechecks and validates
all three.

## Contributing

See [CONTRIBUTING.md](https://github.com/Hoegsgaard/mappergen/blob/main/CONTRIBUTING.md)
for local development, tests and pull requests.

## License

[MIT](LICENSE) © 2026 Mathias Høgsgaard.
