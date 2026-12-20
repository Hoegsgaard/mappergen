# Migrating from AutoMapper TypeScript

AutoMapper TypeScript configures mappings at startup from metadata; MapperGen reads
the types and generates the mappings at build time. The concepts line up one to one,
and most of the configuration disappears, because the types already say it.

## Setup

AutoMapper:

```ts
const mapper = createMapper({ strategyInitializer: classes() });
createMap(mapper, User, UserDto);
```

MapperGen: the mapper is an abstract class, and a mapping is an abstract method.

```ts
/** @mapper */
export abstract class UserMapping {
	abstract toDto(source: User): UserDto;
}
export const userMapping = getMapper(UserMapping);
```

`@AutoMap()` decorators go. The types are the metadata, so `User` and `UserDto` may be
interfaces, type aliases, Prisma payload types or classes alike. The `classes` and
`pojos` strategies have no counterpart; `reflect-metadata` is not needed.

## Members

| AutoMapper                                                                | MapperGen                                                                                                                    |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `forMember(d => d.name, mapFrom(s => s.firstName))`                       | `@map name = firstName`                                                                                                      |
| `forMember(d => d.city, mapFrom(s => s.address.city))`                    | `@map city = address.city`                                                                                                   |
| `forMember(d => d.fullName, mapFrom(s => \`${s.first} ${s.last}\`))`      | `@map fullName = toFullName(.)` with a converter `toFullName(source: User): string`                                          |
| `forMember(d => d.address, mapWith(AddressDto, Address, s => s.address))` | nothing: `abstract toAddress(source: Address): AddressDto` is found by its types                                             |
| `forMember(d => d.password, ignore())`                                    | nothing for a source-only field; `@ignore password` for an optional target                                                   |
| `forMember(d => d.kind, fromValue('user'))`                               | `@map kind = "user"`                                                                                                         |
| `forMember(d => d.note, nullSubstitution('none'))`                        | `@default note = "none"`                                                                                                     |
| `forMember(d => d.petName, condition(s => s.hasPet))`                     | a converter that takes the whole source, `@map petName = petNameOf(.)`, or an optional target bridged from a nullable source |
| `typeConverter(Date, String, d => d.toISOString())`                       | a converter `toIso(value: Date): string`, found by its types wherever a `Date` meets a `string`                              |
| `namingConventions(new CamelCaseNamingConvention())`                      | one `@map` per rename; MapperGen never guesses a name                                                                        |

A field with the same name and compatible types needs nothing in either library. In
MapperGen a field with the same name and different types also needs nothing when one
method on the mapper has those types: `createdAt: Date` to `createdAt: string` finds
`toIso`, and `address: Address` to `address: AddressDto` finds `toAddress`.

## Collections and mutation

| AutoMapper                                  | MapperGen                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `mapper.mapArray(rows, User, UserDto)`      | `abstract toDtos(source: User[]): UserDto[]`, called as `toDtos(rows)` |
| `mapper.mapMutate(row, dto, User, UserDto)` | `abstract update(target: UserDto, source: User): void`                 |
| `mapper.map(row, User, UserDto)`            | `userMapping.toDto(row)`                                               |

The types are in the signature, so a call site names no classes.

## Reverse mapping, profiles and hooks

| AutoMapper                                                        | MapperGen                                                                                                                                                 |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMap(mapper, UserDto, User, ...)` with the renames repeated | `/** @inverse toDto */ abstract toRow(source: UserDto): User`                                                                                             |
| `extend(baseMapping)` and `addProfile`                            | none: rules belong to the method and its types, and mappers do not inherit                                                                                |
| `afterMap((s, d) => ...)`, `beforeMap`                            | a concrete method on the mapper that calls the mapping method and does the rest: `toDtoWithTotals(row) { const dto = this.toDto(row); ...; return dto; }` |
| `constructUsing((s) => new UserDto(...))`                         | a class target's constructor parameters are matched to its fields by name                                                                                 |

## Injection

AutoMapper's NestJS package injects the mapper with `@InjectMapper()`. MapperGen has no
framework code; the generated mapper is a class, so the framework's own provider does
it: `{ provide: UserMapping, useFactory: () => getMapper(UserMapping) }` in Nest, or
`getMapper(UserMapping)` wherever a constant is fine. The
[Nest example](../examples/nest) shows it.

## What changes in how errors show up

AutoMapper reports configuration problems when the mapper is created or runs. MapperGen
reports them when the project builds, with the file and line, and the
[editor plugin](editor-support.md) shows them while you type. The build also refuses a
mapping it would have to guess: a nested object with no mapping method, a target field
with no source, two methods that both fit a field. Each error says what to add.

## Step by step

1. Install MapperGen and add the plugin for your build; see the
   [build integration guide](build-integration.md).
2. For each `createMap(mapper, Source, Dest, ...)`, add `abstract toDest(source:
Source): Dest;` to a mapper class, and turn each `forMember` into a rule from the
   table above. Leave out those the types make unnecessary.
3. Replace `mapper.map(x, Source, Dest)` with `mapping.toDest(x)`, `mapArray` with a
   list mapping method and `mapMutate` with an update method.
4. Build. Every target field the old configuration left to convention is now checked;
   the errors list what is still missing.
5. Remove `@AutoMap()`, the `createMapper` call and `reflect-metadata` when nothing
   else uses them.
