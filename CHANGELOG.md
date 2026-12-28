# Changelog

What is new in `mappergen`, version by version, for those who use the package.

A change goes under `Unreleased` in the pull request that makes it, in the sections
`Action required`, `Added`, `Changed` and `Fixed`. Start it with what it is about, say
what a user notices, and leave out internal changes. `Action required` is for whatever
an upgrade can break, and says what to do about it.

## Unreleased

### Added

- Package: this changelog ships with it.

## 1.2.0 (2026-12-20)

### Action required

- Converters: a protected converter that nothing uses is now an error. Remove it, or
  name it in a rule.

### Added

- Rules on the mapper: `@map`, `@default` and `@ignore` next to `@mapper` apply to every
  mapping method whose target has the field. A method's own rule wins.
- `@map`: a method in a rule can take several sources, as
  `@map rate = CurrencyMapping.toRate(currency, rate, rateDate)`.
- `@map`: a public converter on another mapper can be named, as
  `@map amount = CurrencyMapping.decimalToNumber(amount)`.
- `@map`: a method that takes nothing can be named, as `@map version = apiVersion()`.
- `@inverse`: mirrors renames written on the mapper.
- Editor plugin: completion and rename in rules on the mapper.
- Editor plugin: quick fixes to ignore an unmapped target, remove a rule without effect,
  correct a misspelled tag, and add or remove a converter.

### Changed

- Errors: naming a method with the wrong number of parameters says how many it takes.

## 1.1.0 (2026-12-20)

### Action required

- Nested objects: a field of the same declared object type on both sides is passed
  through, sharing the object with the source. A method such as
  `toAddress(source: Address): Address` is no longer called for it, and the build does
  not say so. Name it with `@map address = toAddress(address)` to keep it.

### Added

- Several sources: a parameter can be a scalar, an array or a nullable object. One named
  like a target field fills that field.
- Single source: a parameter without fields fills the target field it is named like, as
  `toToken(accessToken: string): Token`.
- Arrays: an array can be the only source of an object, as
  `toSummary(items: Item[]): Summary` with `@map count = countOf(items)`.

## 1.0.0 (2026-12-20)

### Action required

- Rules: `@map target=name source=sensorName` is now written `@map name = sensorName`.
- `@convert`, `@delegate`: removed. Write `@map reading = toNumber(reading)` or
  `@map owner = UserMapping.toDto(owner)`; the error shows the rule to use.
- Rules: a rule without effect is an error, such as a rename to the same name.

### Added

- Automatic method lookup: a field with a different type finds the one method whose types
  fit, on this mapper or another. More than one is an error that names them.
- `@map`: source paths (`@map city = address.city`), nested targets
  (`@map address.city = city`), flattening (`@map . = address`), constants
  (`@map kind = "user"`) and values of literal unions (`@map Done = COMPLETED`).
- `@default`: a value for when the source is empty, as `@default note = "none"`.
- `@ignore`: leaves out a target field; `@ignore *` leaves out every one that has no source
  and can do without.
- `@inverse`: mirrors the renames of another method, as `@inverse toDto`.
- Update methods: `update(target, source): void` assigns into an existing object or
  refills an array. With `@patch`, an `undefined` source leaves the field alone.
- Several sources: a mapping method can take more than one parameter.
- Collections: arrays, `Set`, `Map`, records and tuples are mapped element by element.
- Unions: a discriminated union source is mapped member by member.
- Class targets: a constructor that takes the fields by name is called with them.
- Optional fields: left out when the method that maps them returns `undefined` or `null`.
- Bundlers: `mappergen/esbuild`, `rollup`, `webpack`, `rspack` and `unplugin`, next to
  `mappergen/vite`.
- Without a bundler: `mappergen --emit` for plain `tsc`, and `mappergen/register` for
  Node, tsx and ts-node-dev.
- CommonJS: `require('mappergen')` and `node10` module resolution work.
- Editor plugin: `mappergen/language-service` gives errors, completion and rename inside
  rules.
- CLI: `mappergen --inspect [dir]` shows the generated code.
- Compiler API: `createGenerator` reuses its work between builds.
- Examples: plain Node, Prisma with TS:ED, and NestJS.

### Changed

- Naming: a `@mapper` class is called a mapper, its abstract methods mapping methods and
  its concrete methods converters. "Contract" and "delegate" are gone.
- Errors: a type pair nothing maps suggests the converter to write.

### Fixed

- Null: a `null` in a field mapped by a method is kept when the target allows it,
  instead of becoming `undefined` or being left out.
- Rules: a string constant with an invalid escape, such as `"\q"`, is an error instead of
  a crash.
- Types: ambient modules from the project's own `.d.ts` files are found.
- Types: properties of mapped types, such as Prisma payloads, are found.
- Errors: an error about a rule points at the rule's line.

## 0.3.1 (2026-10-04)

### Fixed

- `@delegate`: two contracts of the same name in different files are kept apart.

## 0.3.0 (2026-10-04)

### Changed

- `@delegate`: a contract elsewhere in the project no longer has to be imported, and
  `import type` is enough. An import kept only for the rule can be deleted.

## 0.2.0 (2026-10-04)

### Added

- `@delegate`: maps a nested object with another mapping method, on the same contract or
  another, as `@delegate owner UserMapping.toDto`.
- Null: differences between `null`, `undefined` and optional are bridged when the types
  otherwise match.

## 0.1.0 (2026-09-26)

### Added

- `@mapper`, `getMapper`: mappings generated from the method signatures of an abstract
  class, and checked against the types.
- `@map`: renames a field.
- `@convert`: converts a field with a handwritten method.
- Class targets: the result is a real instance of the class.
- Vite: the plugin `mappergen/vite`, which also serves Vitest.
- CLI: `mappergen --validate` checks the mappings without a build.
- Compiler API: `mappergen/compiler` for other build tools.
