# Mapping rules reference

Complete reference for what MapperGen maps and how. For installation and a first
mapper, start with the [README](../README.md).

- [The mapper](#the-mapper)
- [Rules](#rules)
- [Converters and mapping methods](#converters-and-mapping-methods)
- [Nested objects](#nested-objects)
- [Lists and arrays](#lists-and-arrays)
- [Null and undefined](#null-and-undefined)
- [Class instances](#class-instances)
- [Planned](#planned)

## The mapper

Mark a named, exported abstract class with `@mapper`. Each abstract mapping method
must be public, have one required explicitly typed input parameter and an explicit
return type. `getMapper(Mapper)` returns a typed, cached instance after build
transformation; calling it without transformation fails immediately.

The mapper itself cannot be generic, extend another class, or declare a constructor
or instance fields. Converters are concrete methods on it.

A method's source and target must each be a concrete object shape, or an array on
both sides for a [list mapping method](#lists-and-arrays). A union, tuple, index
signature or call signature as the _whole_ source or target is rejected, and so is an
empty target. Those types remain usable inside the shape: a scalar union such as
`string | null` is an ordinary field, and anything MapperGen will not copy can still
go through a converter.

## Rules

Rules are JSDoc tags on the mapping method. Each `@map` line reads as "target gets
source": the target field on the left, where the value comes from on the right.

| Rule                                  | Behavior                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| Same field name                       | Copy compatible scalar values automatically.                                 |
| Null/undefined mismatch               | Bridge it automatically when the underlying types match.                     |
| Array of scalars                      | Copy into a new array automatically.                                         |
| `@map target = source`                | Rename a source field.                                                       |
| `@map target = method(source)`        | Map the field with a method on this mapper: a converter or a mapping method. |
| `@map target = Mapper.method(source)` | Same, with a mapping method on another mapper. No import needed.             |
| `@map target = method(.)`             | Map the field from the whole source.                                         |
| `@map . = method(.)`                  | On a list mapping method: map every element with that method.                |
| `@ignore target`                      | Leave an optional target out on purpose.                                     |
| Source-only field                     | Exclude it from the result.                                                  |

Whitespace around `=` and inside the parentheses is free: `@map name=sensorName` and
`@map name = sensorName` are the same rule. `.` stands for the whole value, on either
side.

Only target fields are copied. Inherited data fields are supported. Primitive
values, compatible unions of scalar types and built-in `Date` values can be copied
directly, as can arrays of them. Dates remain the same object reference; an array
does not: it is copied, so the target never shares the source's list.

An unknown target field, a missing source field, a method that does not exist, two
rules for one field or an incompatible type fails the build with a source location.
Field names inside rules are checked by MapperGen rather than by TypeScript, so they
have no editor autocomplete or rename support.

`@ignore` leaves a target field out of the result. The target has to be fine without
a value: an optional field, or on a class target a field with an initializer or a
type that allows `undefined`. Ignoring a required field without a default is an
error, since the result would not have the type it claims.

Other JSDoc tags, including documentation tags such as `@param` and `@see`, are left
alone. A tag that looks like a misspelled rule, such as `@maps` or `@ignor`, is
reported with the spelling MapperGen expected.

## Converters and mapping methods

A rule may name a method on the mapper, and the method decides what happens:

- An **abstract** method is a mapping method. MapperGen generates its body and
  checks the nested mapping field by field, exactly like the outer one. Null and
  undefined are bridged at the call site, because a generated method cannot accept
  them.
- A **concrete** method is a converter: your code, called with the source value
  exactly as declared, nullable or not. MapperGen checks that the converter accepts
  the source field and that its result fits the target, and does not look inside it.

```ts
/** @mapper */
export abstract class SensorMapping {
	/**
	 * @map reading = toNumber(reading)
	 * @map placement = toPlacement(placement)
	 * @map label = describe(.)
	 */
	abstract toDto(source: SensorRow): SensorDto;

	abstract toPlacement(source: PlacementRow): PlacementDto;

	protected toNumber(value: string): number {
		return Number(value);
	}

	protected describe(row: SensorRow): string {
		return `${row.sensorName} (${row.id})`;
	}
}
```

`toNumber` and `describe` are converters; `toPlacement` is a mapping method.
`describe(.)` receives the whole source, for a target that is computed from several
fields. Converters must be public or protected instance methods without type
parameters.

## Nested objects

A nested object field is mapped by another mapping method, on this mapper or on
another one in the project. The simplest form names a method on the same mapper:

```ts
/** @mapper */
export abstract class SensorMapping {
	/** @map placement = toPlacement(placement) */
	abstract toDto(source: SensorRow): SensorDto;

	abstract toPlacement(source: PlacementRow): PlacementDto;
}
```

The nested mapping is generated and checked field by field, so adding a field to
`PlacementDto` that cannot be mapped fails the build instead of silently producing
`undefined`. Without a rule, a nested object is an error, never a reference copy.

The mapping method may be declared in any order relative to its caller, may serve
several fields, and may be the mapping method itself for recursive structures. A
cycle between mapping methods is allowed, and ends where the data does: an absent
optional field, a `null`, or an empty array. The types cannot promise that, though;
data that genuinely contains a cycle recurses until the stack runs out.

A mapping method on **another mapper** is named `Mapper.method`, so a mapper you
already use on its own can be reused instead of duplicated:

```ts
/** @mapper */
export abstract class SensorMapping {
	/** @map owner = UserMapping.toDto(owner) */
	abstract toDto(source: SensorRow): SensorDto;
}
```

No import of `UserMapping` is needed. The name is resolved in the file's scope, then
against the project's `@mapper` classes, where it must be unambiguous, and the
generated code imports the mapper itself, calling it through its cached `getMapper`
instance. It still has to carry `@mapper` and belong to the mapping project, or it is
never generated. Only mapping methods can be called across mappers; converters stay
with their own mapper.

A mapping method's parameter cannot be nullable, so MapperGen bridges the empty case
at the call site: `null`, `undefined` and absent values never reach the method, and
the target decides what appears instead, following the table under
[Null and undefined](#null-and-undefined). One difference from a direct copy: an
optional target mapped by a method is omitted even when it also allows `null`.

## Lists and arrays

An array of scalars is copied without a rule. The result is always a new array, so
the target never shares the source's list:

```ts
abstract toDto(source: { tags: string[] }): { tags: string[] };
```

An array of objects takes a mapping method, exactly like a single nested object. The
method maps one element and MapperGen generates the loop:

```ts
/** @mapper */
export abstract class SensorMapping {
	/** @map observers = UserMapping.toDto(observers) */
	abstract toDto(source: SensorRow): SensorDto;
}
```

A mapping method whose source and target are both arrays is a **list mapping
method**. It has no fields of its own, so its one rule is `@map . = method(.)`, naming
the method that maps one element. Useful at a service boundary, where a query returns
a list:

```ts
/** @mapper */
export abstract class UserMapping {
	abstract toDto(source: UserRow): UserDto;

	/** @map . = toDto(.) */
	abstract toDtos(source: readonly UserRow[]): UserDto[];
}
```

Both sides must be arrays; a list source with an object target, or the other way
round, is an error. `readonly T[]` and `ReadonlyArray<T>` work on either side. A
list mapping method is an ordinary mapping method, so a field may use one:
`@map observers = toDtos(observers)` calls it directly instead of mapping element by
element. MapperGen tries the whole value first and falls back to the elements, so
the same rule works whether the method takes one element or the list. A converter
named on a list mapping method receives the whole list.

A tuple is not an array here. Copying `[string, number]` with a spread would produce
`(string | number)[]`, which no longer fits the tuple, so a tuple field reports
_needs an explicit rule_ and a tuple as the whole source or target is rejected as not
being a concrete shape. Use a converter for one until tuples are supported.

A whole array that may be `null` or `undefined` follows the same rules as any other
field, under [Null and undefined](#null-and-undefined). An element that may be
empty is decided by the **target element** instead, since an element cannot be
omitted:

| Source element    | Target element        | Result                                 |
| ----------------- | --------------------- | -------------------------------------- |
| `string \| null`  | `string \| null`      | Copied as it is.                       |
| `string \| null`  | `string \| undefined` | `undefined`.                           |
| `UserRow \| null` | `UserDto \| null`     | `null`; the mapping method is skipped. |
| `UserRow \| null` | `UserDto`             | Build error: nowhere to put it.        |

## Null and undefined

When the underlying types match, MapperGen bridges `null`/`undefined` differences
itself; no converter is needed for a field that only changes how it spells "no
value". A `string | null` source fills a `string | undefined` target, and an
optional source fills a `string | null` target. The target type decides the result:

| Target field                 | Result for a missing source value                                     |
| ---------------------------- | --------------------------------------------------------------------- |
| `field?: string`             | Omitted from the result.                                              |
| `field: string \| undefined` | `undefined`.                                                          |
| `field: string \| null`      | `null`.                                                               |
| `field?: string \| null`     | `null` stays `null`; only an absent or `undefined` source is omitted. |

Optional targets are omitted rather than assigned `undefined`, so the result is the
same with and without `exactOptionalPropertyTypes`. Falsy values are preserved:
`0`, `''`, `false` and `0n` are values, not absence.

A target that allows neither `null`, `undefined` nor absence still fails the build:
`string | null` into `string` has nowhere to put the missing case. Bridging also
never weakens type checking: `number | null` into `string | undefined` still fails.

A converter disables bridging for its field and assigns the converter's result as-is.
Use one when you want an optional target set to `undefined` rather than omitted. A
converter receives the source value exactly as declared, nullable or not. A mapping
method is the opposite: bridging stays on, because a generated mapping method cannot
accept `null` or `undefined`.

Optional target fields still require a source, or an `@ignore`. When both fields are
optional and there is no converter, an absent source field is omitted from the
result.

## Class instances

Interface and object-literal targets produce plain objects. Class targets produce
real instances: MapperGen calls `new Target()` and then assigns the mapped public
data fields. Constructors, field initializers and inherited behavior run normally;
methods, accessors and private/protected state are retained, not copied from the
source.

The target class may be imported with `import type`; generated code adds the value
import it needs. Named, default and namespace imports are supported. Use the class
reference itself as the return type, rather than a type alias to the class.

Class targets must be concrete and have a public constructor callable without
arguments. Optional and default constructor parameters are allowed. Public data
fields must be writable and still need source fields, even when initialized or
optional, unless they are ignored with `@ignore`. When no converter is used and the
source value is absent, or is a `null`/`undefined` the field cannot hold, the
matching optional target field retains the constructor's default rather than being
overwritten. A real value is assigned normally, as is an `undefined` whose target
type explicitly allows it.

Constructor arguments and assignment to readonly fields or accessors are not
supported. Constructors run before field assignment, so they cannot validate mapped
values at construction time. Class methods and getters remain available after
mapping, but do not run automatically to validate the result.

The `!` in `id!: string` declares that the field will be assigned after
construction; MapperGen performs that assignment. Artificial default values are not
required.

## Planned

The grammar below is decided but not implemented. It is listed so that today's
rules are written in a way that stays valid.

- **Update mapping.** A mapping method with two parameters, target first, that returns
  `void` fills an existing object instead of creating one:
  `abstract update(target: SensorDto, source: SensorRow): void;`
- **Inverse mapping.** `@inverse toDto` on a mapping method derives its rules from
  the named method with the sides swapped. The tag is reserved and reported as not
  supported yet.
- **Nested paths.** `@map city = address.city` reads through a nested source object,
  and `@map address.city = city` fills a nested target. Both are reported as not
  supported yet.
