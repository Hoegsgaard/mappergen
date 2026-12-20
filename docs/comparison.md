# How MapperGen compares

Three ways to get a database row into an API model in TypeScript, and what each one
guarantees. The point of comparison is the failure mode: what happens when the row
gains a column, the model loses a field, or someone renames `firstName`.

## Handwritten mapping and spread

```ts
function toDto(row: UserRow): UserDto {
	return { ...row, name: row.firstName };
}
```

The compiler checks the result against `UserDto`, which is as good as checking gets:
a missing required field is an error. Two things slip through. A spread copies every
source field, so `passwordHash` and `organisationId` ride along into the response
unless they are destructured away by hand, and no compiler error says so. And an
object with many fields and a few renames is written once per method, in both
directions, with the same rename repeated in `toDto`, `toDtos`, `update` and `toRow`.
When the mapping is small this is the right tool, and the one MapperGen's generated
code is meant to be indistinguishable from.

## AutoMapper TypeScript

[`@automapper/core`](https://github.com/nartc/mapper) and its companions configure a
mapper at startup, `createMap(mapper, User, UserDto, forMember(...))`, from metadata
the types do not carry at runtime: `@AutoMap()` decorators with the `classes` strategy,
or a metadata map with `pojos`. The destination selectors in `forMember` are typed, so
a misspelled field is caught; whether every destination member gets a value is decided
when the mapper runs, because the metadata is. The mapping itself is interpreted at
runtime, with reflection on the metadata. The packages are ESM-only and, as of version
10, require Node 22 or later and support NestJS 12.

The trade is familiar from the Java original: a rich runtime configuration API
(profiles, `extend`, naming conventions, `afterMap`, type converters) against
configuration that lives next to the types rather than in them, and that the compiler
cannot read.

## ts-mapstruct

[`ts-mapstruct`](https://github.com/ugoevola/ts-mapstruct) takes MapStruct's shape to
TypeScript with decorators: a class marked `@Mapper()`, methods marked `@Mappings({
target: 'cn', source: 'userDto.fname' }, { target: 'fullName', expression:
'getConcatProperties(userDto.fname, userDto.lname)' })` whose body returns an empty
target. The target, source and expression are strings, so the compiler does not see
them; the README describes invalid options raising an error when the mapper is
instantiated. It is a small project.

## MapperGen

MapperGen reads the method signatures and generates the method bodies at build time,
in memory, from the types the project already has. A target field with no source and
no rule fails the build, with the file and line. A source-only field is dropped. A
nested object is never copied by reference; it needs a mapping method, which is
generated and checked the same way. Rules are JSDoc tags on the method, `@map target =
source`, checked by MapperGen against the types, and completed and renamed by the
[editor plugin](editor-support.md). The generated code is what a careful developer
would write by hand, and the runtime is a cached instance lookup.

|                        | Handwritten      | AutoMapper TS                 | ts-mapstruct                   | MapperGen                           |
| ---------------------- | ---------------- | ----------------------------- | ------------------------------ | ----------------------------------- |
| Mapping decided        | by the compiler  | at startup, from metadata     | at instantiation, from strings | at build, from types                |
| Missing target field   | compile error    | runtime                       | runtime                        | build error with location           |
| Source-only field      | copied by spread | per metadata                  | per decorator                  | dropped                             |
| Nested objects         | by hand          | nested `createMap`            | by hand or expression          | mapping method, generated           |
| Renames across methods | repeated         | repeated per `createMap`      | repeated per method            | once, mirrored with `@inverse`      |
| Runtime                | none             | reflection and interpretation | reflection                     | none beyond a lookup                |
| Editor                 | full             | selectors typed               | strings                        | errors, completion, rename in rules |

## Performance

The generated code is a plain object literal or a sequence of assignments, with a
`.map` per list and a call per nested object, so it runs as fast as the handwritten
version of the same mapping. `npm run bench` in a checkout maps a row with nine fields,
a nested object, a list of nested objects, a scalar array, a converted number and a
nullable string, one million times per round:

```
Node v22.18.0, arm64
generated      491 ns/op  (median of 7 rounds, 1,000,000 each)
handwritten    490 ns/op  (median of 7 rounds, 1,000,000 each)
ratio 1.00x
```

Measured on an Apple Silicon laptop; the absolute numbers vary by machine, the ratio
does not.
