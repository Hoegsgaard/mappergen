# Mapping rules reference

Complete reference for what MapperGen maps and how. For installation and a first
mapper, start with the [README](../README.md).

- [The mapper](#the-mapper)
- [Rules](#rules)
- [Source paths and flattening](#source-paths-and-flattening)
- [Constants and defaults](#constants-and-defaults)
- [Finding a method by its types](#finding-a-method-by-its-types)
- [Converters and mapping methods](#converters-and-mapping-methods)
- [Nested objects](#nested-objects)
- [Nested targets](#nested-targets)
- [Lists and arrays](#lists-and-arrays)
- [Null and undefined](#null-and-undefined)
- [Class instances](#class-instances)
- [Value mappings](#value-mappings)
- [Update mapping](#update-mapping)
- [Several sources](#several-sources)
- [Inverse mapping](#inverse-mapping)
- [Union sources](#union-sources)

## The mapper

Mark a named, exported abstract class with `@mapper`. Each abstract mapping method
must be public, with required, explicitly typed parameters and an explicit return
type. Most take one source and return the target; a method can also take
[several sources](#several-sources), or take the target first and return `void` to
[update it](#update-mapping). `getMapper(Mapper)` returns a typed, cached instance
after build transformation; calling it without transformation fails immediately.

The mapper itself cannot be generic, extend another class, or declare a constructor
or instance fields. Converters are concrete methods on it; what they need beyond the
value, such as a formatter, lives in module scope next to the mapper.

A rule several methods share is written once, on the mapper, next to `@mapper`.
`@map`, `@default` and `@ignore` there apply to every mapping method whose target has
the field, and are skipped where it has none:

```ts
/**
 * @mapper
 * @map external = isSet(intakeLinkId)
 */
export abstract class ExpenseMapping {
	abstract toDto(source: ExpenseRow): ExpenseDto;
	abstract toDetail(source: ExpenseRow): ExpenseDetailDto;
	abstract toTrack(source: ExpenseRow): TrackDto; // no `external`: the rule is skipped

	protected isSet(value: string | null): boolean {
		return value !== null;
	}
}
```

Where the target has the field, the rule is checked as if written on the method, so a
source that does not fit one method is an error on the mapper's line. A method's own
rule for the field wins: another `@map`, an `@ignore`, or `@map external = external`
to get the plain copy back. A rule on the mapper that no method has a target for, and
a method rule that repeats the mapper's, are errors, like any rule without effect.
`@inverse`, `@patch`, value rules and flattening belong on a method.

Mapping methods are not generic either. A generic wrapper such as `Page<T>` is mapped
by a method declared for the instantiation at hand, `abstract toUserPage(source:
Page<UserRow>): Page<UserDto>`, whose `items` find `toDto` by their types; one such
method per pair of types.

A method's source and target must each be a concrete object shape, or a collection
on both sides for a [list mapping method](#lists-and-arrays). A source may also be a
[discriminated union](#union-sources) of object shapes. A tuple or call signature as
the _whole_ source or target is rejected, and so is an empty target. Those types
remain usable inside the shape: a scalar union such as `string | null` is an ordinary
field, and anything MapperGen will not copy can still go through a converter.

## Rules

Rules are JSDoc tags on the mapping method. Each `@map` line reads as "target gets
source": the target field on the left, where the value comes from on the right. Most
fields need none: see [Finding a method by its types](#finding-a-method-by-its-types).

| Rule                                  | Behavior                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| Same field name                       | Copy compatible scalar values, or call the one method whose types fit.                    |
| Null/undefined mismatch               | Bridge it automatically when the underlying types match.                                  |
| Array of scalars                      | Copy into a new array automatically.                                                      |
| `@map target = source`                | Take another source field, or a path into one: `@map city = address.city`.                |
| `@map address.city = source`          | Fill a nested target: `address` is built from the rules on its fields.                    |
| `@map target = method(source)`        | Name the method yourself: a converter or a mapping method on this mapper.                 |
| `@map target = Mapper.method(source)` | Same, with a mapping method on another mapper. No import needed.                          |
| `@map target = method(.)`             | Map the field from the whole source.                                                      |
| `@map target = method(a, b)`          | Give the method several sources, each a path or `.`.                                      |
| `@map target = method()`              | Fill the target from a method that takes nothing.                                         |
| `@map target = Mapper.converter(a)`   | A public converter on another mapper, by name.                                            |
| `@map target = "constant"`            | Set a target to a string, number, boolean or `null`.                                      |
| `@default target = "value"`           | What an empty source value becomes, instead of what the target type says.                 |
| `@map . = source`                     | Flatten: fill target fields from this nested source before the source itself.             |
| `@map . = method(.)`                  | On a list mapping method: name the method for each element.                               |
| `@ignore target`                      | Leave an optional target out on purpose.                                                  |
| `@ignore *`                           | Leave out every target without a source that can do without one.                          |
| `@inverse method`                     | Reuse a sibling method's renames the other way round.                                     |
| `@patch`                              | On an update method: an undefined source leaves the field alone.                          |
| Rule on the mapper                    | `@map`, `@default`, `@ignore` next to `@mapper`: every method whose target has the field. |
| `@map target = param.field`           | With several sources: say which parameter a field comes from.                             |
| `@map target = param`                 | With several sources: the whole parameter. One named like a target needs no rule.         |
| Source-only field                     | Exclude it from the result.                                                               |

Whitespace around `=` and inside the parentheses is free: `@map name=sensorName` and
`@map name = sensorName` are the same rule. `.` stands for the whole value, on either
side.

Only target fields are copied. Inherited data fields are supported. Primitive
values, compatible unions of scalar types and built-in `Date` values can be copied
directly, as can arrays of them. Dates remain the same object reference; an array
does not: it is copied, so the target never shares the source's list.

An unknown target field, a missing source field, a method that does not exist, two
rules for one field or an incompatible type fails the build with a source location.
So does a rule that changes nothing: `@map id = id` where `id` is copied anyway, a
`@map . = owner` no target field reads from, or an `@inverse` of a method without
renames. A rule that is there is a rule that does something. Field names inside rules
are checked by MapperGen rather than by TypeScript; the
[editor plugin](editor-support.md) gives them completion and rename.

`@ignore` leaves a target field out of the result. The target has to be fine without
a value: an optional field, or on a class target a field with an initializer or a
type that allows `undefined`. Ignoring a required field without a default is an
error, since the result would not have the type it claims.

`@ignore *` says the same for every target that has no source and no rule, at once.
It fits targets built for a database: a Prisma create input makes every column with
a default optional, and listing each one with `@ignore` says nothing. A required
target without a source is still an error, so the rule never hides a missing field.

Other JSDoc tags, including documentation tags such as `@param` and `@see`, are left
alone. A tag that looks like a misspelled rule, such as `@maps` or `@ignor`, is
reported with the spelling MapperGen expected.

## Source paths and flattening

The right side of `@map` may be a path into the source, with as many segments as the
types allow. Anything the type has is a segment: a field of a nested object, an
array's `length`, a Prisma `_count`:

```ts
/** @mapper */
export abstract class ExpenseMapping {
	/**
	 * @map orgName = organisation.name
	 * @map ownerPhone = owner.phone
	 * @map attachmentCount = attachments.length
	 */
	abstract toDto(source: ExpenseRow): ExpenseDto;
}
```

A segment behind a value that may be `null` or `undefined` is read with `?.`, and the
result then counts as possibly `undefined`: the target decides what appears, under
[Null and undefined](#null-and-undefined). With `owner: UserRow | null`, an
`ownerPhone: string | null` target gets `null` for a missing owner, an optional target
is omitted, and a `string` target is an error. A path's value is converted like any
other: `@map amount = toNumber(payment.amount)` names a method for it, and a method is
found by its types when none is named.

`@map . = user` flattens: every target field without a rule of its own is looked up on
`user` first, then on the source itself. A field found in both places is an error,
resolved by naming one: `@map id = user.id`. Several sources may be flattened; a field
found on two of them is an error the same way. When the flattened source may be
`null` or `undefined`, each field read from it follows the path rules above.

## Constants and defaults

A literal on the right side of `@map` sets the target to that value, without a
source: a string in single or double quotes, a number, `true`, `false` or `null`. The
literal has to be assignable to the target type.

```ts
/** @mapper */
export abstract class ExpenseMapping {
	/**
	 * @map kind = "expense"
	 * @map version = 2
	 */
	abstract toDto(source: ExpenseRow): ExpenseDto;
}
```

`@default target = "value"` keeps the source but says what an empty value becomes,
instead of what the target type would say. It applies wherever MapperGen would bridge
`null`, `undefined` or an absent field, around a copy or a method alike, and it is an
error on a field whose source is never empty:

```ts
/** @mapper */
export abstract class SensorMapping {
	/**
	 * @default color = "000000"
	 * @default reading = 0
	 */
	abstract toDto(source: { color: string | null; reading: Decimal | null }): SensorDto;

	protected toNumber(value: Decimal): number {
		return value.toNumber();
	}
}
```

`color` is `"000000"` for a `null` row value; `reading` goes through `toNumber` when
present and is `0` otherwise.

## Finding a method by its types

When a field cannot be copied, MapperGen looks for a method whose parameter accepts
the source value and whose result fits the target: first among this mapper's own
methods, then among the mapping methods of every other `@mapper` in the project.
Exactly one has to fit; the field then needs no rule.

```ts
/** @mapper */
export abstract class SensorMapping {
	abstract toDto(source: SensorRow): SensorDto;

	abstract toPlacement(source: PlacementRow): PlacementDto;

	protected toNumber(value: Decimal): number {
		return value.toNumber();
	}
}
```

Here `reading: Decimal` becomes `reading: number` through `toNumber`, `placement`
goes through `toPlacement`, and `owner: UserRow` through `UserMapping.toDto` in
another file, all without a rule.

When several methods fit, a method declared for exactly the field's types wins over
one whose types merely happen to be compatible, so two look-alike classes with the
same fields still find their own methods, and a converter for a different list type
does not take over a list it happens to fit. Among equally exact methods, how the
method takes the value decides:

1. The whole value as declared, nullable or not.
2. The whole value with `null`/`undefined` kept away from it, bridged as under
   [Null and undefined](#null-and-undefined).
3. Each element of an array, as declared.
4. Each element, with empty elements bridged.

When that still leaves several methods, the build stops and lists them; name one
with `@map`. A field that is copied needs no method and never looks for one, so a
converter from `string` to `string` is only used where it is named.

A method is never applied to its own whole source. A mapping method may be found for
a field of its own source, which is how a recursive structure maps itself.

An `any` or `unknown` source field carries no type to match, so only a method whose
parameter is `unknown` takes it, named or found. That is the place to validate a JSON
column from the database.

## Converters and mapping methods

A method named in a rule, or found by its types, is one of two things:

- An **abstract** method is a mapping method. MapperGen generates its body and
  checks the nested mapping field by field, exactly like the outer one.
- A **concrete** method is a converter: your code. MapperGen checks that it accepts
  the source value and that its result fits the target, and does not look inside it.

Both are called the same way. A method that accepts the source value as declared,
`null` and all, gets it as it is. A method that does not accept `null` or
`undefined` never sees them: the empty case is bridged at the call site, and the
target decides what appears instead, following [Null and undefined](#null-and-undefined).
A method that takes one element is applied to each element of an array, with empty
elements decided by the target element.

```ts
/** @mapper */
export abstract class SensorMapping {
	/**
	 * @map reading = toNumber(reading)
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
fields; a rule is always needed for that, since nothing else says which target the
method serves. Converters must be public or protected instance methods without type
parameters. A protected converter that no rule names and no field has the types for
is dead code, and an error: remove it, or name it.

A converter belongs to its mapper: it is found by its types there and nowhere else.
A public one can still be named from another mapper, the way a mapping method is:
`@map amount = CurrencyMapping.decimalToNumber(amount)`. That keeps what maps a
field readable from the rule, at the cost of one rule per field; a converter several
mappers need throughout is cheaper written in each.

A method may take several sources, each written as a path or `.`, in the order of
its parameters. The method has to take exactly that many, and each value as it is
read; a method with several parameters is never found by its types, only named:

```ts
/** @mapper */
export abstract class ExpenseMapping {
	/** @map referenceRate = CurrencyMapping.toRate(currency, referenceRate, referenceRateDate) */
	abstract toDto(source: ExpenseRow): ExpenseDto;
}

/** @mapper */
export abstract class CurrencyMapping {
	abstract toRate(currency: Currency, rate: number, rateDate: Date): RateDto;
}
```

An argument that may be `null` or `undefined` where the parameter takes neither
keeps the method from being called: the target is then empty, following the rules
under [Null and undefined](#null-and-undefined), so `referenceRate` above is left
out when the row has no `referenceRate` or `referenceRateDate`. A target that has to
have a value is an error, as with any empty source; a `@default` fills it instead.

A method that takes nothing is written `method()`: `@map version = apiVersion()`
fills the target with what the method returns, whatever the source holds.

## Nested objects

A nested object field is mapped by another mapping method, on this mapper or on
another one in the project. Without a rule, the one mapping method with the field's
types is used; a rule names one when you want to be explicit, or when several fit:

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
`undefined`. A nested object is never copied by reference: when no method fits, the
build stops. The one exception is a field of the very same declared type on both
sides, such as a DTO carried into a larger DTO: there is nothing to leave behind, so
the value passes through as it is, also as the elements of an array.

The mapping method may be declared in any order relative to its caller, may serve
several fields, and may be the mapping method itself for recursive structures. A
cycle between mapping methods is allowed, and ends where the data does: an absent
optional field, a `null`, or an empty array. The types cannot promise that, though;
data that genuinely contains a cycle recurses until the stack runs out.

A mapping method on **another mapper** is found the same way, or named as
`Mapper.method`:

```ts
/** @mapper */
export abstract class SensorMapping {
	/** @map owner = UserMapping.toDto(owner) */
	abstract toDto(source: SensorRow): SensorDto;
}
```

No import of `UserMapping` is needed. A named mapper is resolved in the file's scope,
then against the project's `@mapper` classes, where it must be unambiguous. Either
way the generated code imports the mapper itself and calls it through its cached
`getMapper` instance. The mapper has to carry `@mapper` and belong to the mapping
project, or it is never generated. Only mapping methods are reached across mappers;
converters stay with their own.

A mapping method's parameter cannot be nullable, so MapperGen bridges the empty case
at the call site: `null`, `undefined` and absent values never reach the method, and
the target decides what appears instead, following the table under
[Null and undefined](#null-and-undefined), exactly as a copied field does.

## Nested targets

The other way round from flattening: a flat source fills a nested target. A rule
whose target is a path, `@map address.city = city`, builds `address` from rules on
its fields, without a method for it:

```ts
interface Row {
	id: string;
	city: string;
	zip: string;
	street: string;
}
interface Dto {
	id: string;
	address: { city: string; zip: string; street: string };
}

/** @mapper */
export abstract class UserMapping {
	/** @map address.city = city */
	abstract toDto(source: Row): Dto;
}
```

One rule is enough to say that `address` is built here. Its other fields follow the
rules a top-level field follows: `zip` and `street` are copied from the source fields
of the same name, a field with a different type finds the method for its types, and
a required field with no source is an error naming the path, `address.zip`. Every
rule works on a nested path: `@map address.country = "DK"`,
`@default address.zip = "0000"`, `@ignore address.note`, a converter with
`@map address.geo.lat = toText(lat)`, and paths as deep as the target goes. A nested
target is built whenever its method runs, also when it is optional.

A nested target that is a class is not built this way, since its constructor and
fields are its own business: map it with a method, `@map address = toAddress(.)`. A
field cannot have both a rule of its own and rules for its fields; keep one.

In an [update](#update-mapping), a nested object that is always there is filled in
place, field by field, like the target itself, so its other fields and identity are
kept. An optional or nullable nested object is built fresh, since there may be
nothing to fill. `@inverse` mirrors a nested path both ways: `@map city =
address.city` on `toDto` gives `@map address.city = city` to the way back.

## Lists and arrays

An array of scalars is copied without a rule. The result is always a new array, so
the target never shares the source's list:

```ts
abstract toDto(source: { tags: string[] }): { tags: string[] };
```

`Set`, `Map` and records (`Record<string, T>` or an index signature) are collections
too and follow every rule in this section: they are copied into new instances, their
values are mapped by the method for the value types, and a mapping method may take
one on both sides. A `Map`'s or record's keys are copied as they are, so they have to
be scalars the target's key type accepts. A collection only ever maps to one of the
same kind; turning a `Set` into an array is a converter's job.

An array of objects takes a mapping method, exactly like a single nested object: the
one method with the element's types is used, or the one you name. The method maps one
element and MapperGen generates the loop:

```ts
/** @mapper */
export abstract class SensorMapping {
	/** @map observers = UserMapping.toDto(observers) */
	abstract toDto(source: SensorRow): SensorDto;
}
```

A mapping method whose source and target are both arrays is a **list mapping
method**. It has no fields of its own; the element mapping method is found by its
types, or named with `@map . = method(.)`. Useful at a service boundary, where a query
returns a list:

```ts
/** @mapper */
export abstract class UserMapping {
	abstract toDto(source: UserRow): UserDto;

	abstract toDtos(source: readonly UserRow[]): UserDto[];
}
```

Both sides must be arrays; a list source with an object target, or the other way
round, is an error. `readonly T[]` and `ReadonlyArray<T>` work on either side. A
list mapping method is an ordinary mapping method, so a field may use one: a method
that takes the whole list is preferred over mapping element by element, whether found
or named. A converter that takes one element is applied per element the same way.

A list mapping method that returns `void` is an **update**: it replaces the contents
of the target array in place, so whoever holds the array sees the new elements:

```ts
abstract update(target: UserDto[], source: readonly UserRow[]): void;
```

The elements are mapped as the returning form would map them, then the array is
emptied and refilled. Only a mutable array can be filled in place; a `readonly`
array, a `Set`, a `Map` or a record has to be returned instead.

A tuple is not a collection: each position has its own type and is settled on its
own, copied or mapped by the method for its types, the way a field is. `[UserRow,
Date]` becomes `[UserDto, string]` through `toDto` and a `Date` converter. Both
sides have to be fixed-length tuples of the same length; a tuple with optional or
rest elements, or a tuple as the whole source or target, takes a converter.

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

A target that allows both `null` and `undefined` gets the empty value as it was.
Optional targets are omitted rather than assigned `undefined`, so the result is the
same with and without `exactOptionalPropertyTypes`. Falsy values are preserved:
`0`, `''`, `false` and `0n` are values, not absence. These rules hold for copied
fields, collections and fields mapped by a method alike.

A target that allows neither `null`, `undefined` nor absence still fails the build:
`string | null` into `string` has nowhere to put the missing case. Bridging also
never weakens type checking: `number | null` into `string | undefined` still fails.

A converter that accepts the nullable source type gets the value as it is. Its result
is assigned as-is, with one exception: an optional target is left out when the result
is `null` or `undefined`, whether or not `exactOptionalPropertyTypes` is on, so the
converter decides whether the field appears. A target declared `string | undefined`
gets the `undefined`. A converter or mapping method that does not accept `null` or
`undefined` is bridged like a copy: the empty case never reaches it, and the target
decides what appears.

This is also how a field is mapped on a condition. The converter sees what it needs,
the whole source if need be, and returns `undefined` when the field should not be
there:

```ts
/** @map petName = petNameOf(.) */
abstract toDto(source: UserRow): UserDto;

petNameOf(source: UserRow): string | undefined {
	return source.hasPet ? source.petName : undefined;
}
```

The result is computed once; `petName` is present in the output only when the
converter has a value. The same holds for a method found by its types.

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
import it needs. A source or target may also be an intersection of object shapes,
such as a database row joined with its relations. Named, default and namespace imports are supported. Use the class
reference itself as the return type, rather than a type alias to the class.

Class targets must be concrete with a public constructor. A constructor callable
without arguments is called that way. Otherwise its parameters are matched to the
target's public fields by name, and each is passed the value mapped for that field,
so a class with `readonly` fields or parameter properties is a target like any other:

```ts
export class UserDto {
	constructor(
		readonly id: string,
		public name: string,
		label: string,
	) {
		this.label = label.toUpperCase();
	}
	readonly label: string;
	email?: string;
}
```

`id`, `name` and `label` go through the constructor and `email` is assigned
afterwards. A parameter without a field of its name, such as `constructor(data:
Partial<UserDto>)`, is an error, as is an overloaded constructor without a form
callable without arguments. A `readonly` field has to be a constructor parameter.
Ignoring a field the constructor requires is an error; an optional parameter is
passed `undefined`. Public data fields still need source fields, even when
initialized or optional, unless they are ignored with `@ignore`. When no converter is used and the
source value is absent, or is a `null`/`undefined` the field cannot hold, the
matching optional target field retains the constructor's default rather than being
overwritten. A real value is assigned normally, as is an `undefined` whose target
type explicitly allows it.

Accessors are not assigned. Fields outside the constructor are assigned after it
runs, so a constructor only sees the values it is passed. Class methods and getters
remain available after mapping, but do not run automatically to validate the result.

The `!` in `id!: string` declares that the field will be assigned after
construction; MapperGen performs that assignment. Artificial default values are not
required.

## Value mappings

A mapping method whose source and target are both unions of string or number literals
maps values rather than fields, the way a database status becomes an API status. A
value with the same name on both sides maps itself; the rest are named with `@map`,
reading as "target gets source" like every other rule:

```ts
type RowStatus = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
type DtoStatus = 'Active' | 'Done' | 'Cancelled';

/** @mapper */
export abstract class ExpenseMapping {
	abstract toDto(source: ExpenseRow): ExpenseDto;

	/**
	 * @map Active = ACTIVE
	 * @map Done = COMPLETED
	 * @map Cancelled = CANCELLED
	 */
	abstract toStatus(source: RowStatus): DtoStatus;
}
```

Every source value has to end up somewhere; a source value with no same-named target
value and no rule fails the build, listing the values left. Target values may go
unused. A value that is not an identifier is written as a string: `@map "in progress"
= 2`. A field whose types match the method's, such as `status: RowStatus` to
`status: DtoStatus`, finds the method like any other, and a nullable field is bridged
around it.

Prisma enums are literal unions and work as they are. TypeScript's own `enum`
declarations are not supported in value mappings yet; use a converter for those.

## Update mapping

A mapping method that returns `void` fills an existing object instead of creating
one. Its first parameter is the target, the rest are sources:

```ts
/** @mapper */
export abstract class SensorMapping {
	abstract toDto(source: SensorRow): SensorDto;

	/** @map name = sensorName */
	abstract update(target: SensorDto, source: SensorRow): void;
}

const dto = mapping.toDto(row);
mapping.update(dto, changedRow);
```

The rules are the same as for a fresh mapping, and so is the result: after `update`
the target holds exactly what `toDto` would have returned. Every target field is
assigned, including fields the source leaves empty, and an optional target whose
optional source is absent is deleted rather than left stale. A required target
without a source is still an error, since the target would keep a value from
somewhere else.

A class target is updated in place, so its identity, private fields and methods are
kept. `@ignore` works for any field of an update, not only optional ones; the field
keeps what it had. An update between two arrays replaces the array's contents, see
[Lists and arrays](#lists-and-arrays); values are not updated in place, a method
between two literal unions returns its result.

### Patches

A PATCH body means something else by an absent field: leave it alone. `@patch` on an
update method says so. A target field whose source is `undefined`, absent or
explicitly so, is not touched; `null` still clears it, the way the target allows,
and a field whose source cannot be undefined is assigned as in any update:

```ts
interface UserPatch {
	name?: string;
	nickname?: string | null;
}

/** @mapper */
export abstract class UserMapping {
	/**
	 * @patch
	 * @ignore id
	 */
	abstract patch(target: UserRow, source: UserPatch): void;
}
```

`patch(row, {})` changes nothing; `patch(row, { nickname: null })` removes the
nickname and leaves the name. A converter named for a field is called only when the
field is there, and a method whose result decides whether the field appears is
computed inside that check. A `@default` only applies to `null` in a patch, so one
on a source that cannot be `null` is reported as never used. A nested target that is
always there is patched field by field; an optional one is built fresh and needs its
sources.

An update method is never picked up when a field looks for a method by its types,
and cannot be named in a rule; it is called from your code.

## Several sources

A mapping method can take more than one source parameter, of any type. The
parameters keep their names, and a field is looked up in all of them that have
fields:

```ts
/** @mapper */
export abstract class ExpenseMapping {
	/**
	 * @map id = row.id
	 * @map viewerRole = viewer.role
	 * @map orgName = viewer.org.name
	 */
	abstract toDto(row: ExpenseRow, viewer: Viewer): ExpenseDto;
}
```

A source path may start with a parameter name, and does so whenever a parameter has
that name. Without one, the field is searched in every parameter; a field found in
several is an error naming the places, so a `viewer.id` never slips in for a `row.id`
unnoticed. `.` stands for one whole value and names none of several, so a rule such
as `@map actor = toActor(viewer)` names the parameter instead. A method with several
sources is never found by a field's types; it is called from your code, or named in
a rule from another method with the same parameters. Flattening with
`@map . = row.owner` works as with one source.

A parameter is also a value of its own. One named like a target field fills it whole,
ahead of any field of that name, and goes through the same copy, bridging and method
lookup as a field would: a scalar is copied, an array of rows goes through the
mapping method for its elements, a nullable value is bridged. So a parameter does
not need fields at all:

```ts
/** @mapper */
export abstract class IntakeMapping {
	/**
	 * @map open = org.intakeOpen
	 * @map linkToken = link.token
	 * @map externalDimensionIds = toIds(dimensions)
	 */
	abstract toStatus(org: Org, link: IntakeLink | null, dimensions: Dimension[]): Status;

	abstract toOptions(dimensions: Dimension[], currencies: Currency[]): Options;

	abstract toToken(accessToken: string): AccessToken;

	protected toIds(value: Dimension[]): string[] {
		return value.map((dimension) => dimension.id);
	}
}
```

`toOptions` needs no rule: `currencies` is the parameter, copied into a new array, and
`dimensions` goes through the one mapping method that maps a `Dimension`. A path into
a nullable parameter reads through `?.`, so `link.token` is `string | undefined` and
fills an optional target or is bridged. A lone parameter without fields keeps its
name too, as `toToken` shows. A list target is still built from one source parameter.

An update method takes the target first and then any number of sources:
`abstract update(target: Dto, row: Row, viewer: Viewer): void`.

## Inverse mapping

The way back from a DTO is usually the same renames read the other way. `@inverse`
names a sibling mapping method on the same mapper and reuses its `@map` renames with
the sides swapped:

```ts
/** @mapper */
export abstract class ExpenseMapping {
	/** @map amount = amountCents */
	abstract toDto(source: ExpenseRow): ExpenseDto;

	/** @inverse toDto */
	abstract toRow(source: ExpenseDto): ExpenseRow;

	toCents(amount: number): number {
		return Math.round(amount * 100);
	}
	toAmount(cents: number): number {
		return cents / 100;
	}
}
```

`toRow` gets `@map amountCents = amount` from its sibling. Converters are not
mirrored: a converter runs one way, so the field finds the one for the way back by
its types, or you name it. Only renames are inherited, nested on either side:
`@map city = address.city` comes back as `@map address.city = city`. A constant, a
flattening, a default, an ignore or a path into one of several parameters says
something about one direction only and stays where it was written. A rule the
inverse method writes itself wins over an inherited one, also when the two meet at
different depths, and the method still has to cover every target, with errors
reported on the `@inverse` line when an inherited rename does not fit. A rename
written on the mapper that reaches the sibling is mirrored the same way. An `@inverse`
of a method with nothing to mirror is an error. Value mapping methods mirror their
values the same way: `@map Done = COMPLETED` on `toStatus` gives
`@map COMPLETED = Done` to an `@inverse toStatus` method.

## Union sources

A mapping method whose source is a union of object shapes with a discriminant, a
field every member declares with a literal value of its own, maps each member with
the method for it. The method is found by the member's types the way a field finds
one, or named with the member's discriminant value on the left:

```ts
type Shape = Circle | Square; // both carry kind: 'circle' | 'square'

/** @mapper */
export abstract class ShapeMapping {
	/** @map square = toBigSquare(.) */
	abstract toDto(source: Shape): ShapeDto;

	abstract toCircle(source: Circle): CircleDto;
	abstract toSquare(source: Square): SquareDto;
	toBigSquare(source: Square): SquareDto { ... }
}
```

The generated body switches on the discriminant, so TypeScript checks that every
member is handled. Each member's method has to produce the target type, which may
itself be a union. The target decides nothing here: a union _target_ is only ever
produced by the member methods. A field of a union type finds such a method like any
other, so a `shape: Shape` field maps through `toDto` without a rule. Members whose
discriminant is a TypeScript `enum` are not supported yet; declare the values as
literals.
