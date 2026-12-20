# Changelog

## 1.2.0 (2026-12-21)

### Added

- Rules on the mapper. `@map`, `@default` and `@ignore` written next to `@mapper`
  apply to every mapping method whose target has the field and are skipped where it
  has none. A method's own rule for the field wins, `@map x = x` restores the plain
  copy, and a rule that applies nowhere or a method rule that repeats the mapper's is
  an error. The editor plugin completes and renames inside them.
- A method in a rule may take several sources: `@map rate = CurrencyMapping.toRate(currency, rate, rateDate)`.
  Each argument is a path or `.`, read as declared; an argument that may be empty
  where the parameter takes no empty value leaves the target empty, the way an empty
  source does. A method with several parameters is only reached by name.
- `@inverse` mirrors a rename written on the mapper that reaches the sibling.
- A public converter on another mapper can be named like a mapping method,
  `@map amount = CurrencyMapping.decimalToNumber(amount)`.
- A method that takes nothing is named `method()`: `@map version = apiVersion()`.
- A protected converter that no rule names, no field has the types for and no code in
  the class calls is an error, like a rule without effect.
- Quick fixes in the editor plugin: ignore an unmapped target, remove a rule without
  effect, correct a misspelled tag, add the converter an error suggests, remove an
  unused converter.

### Changed

- Naming a method with the wrong number of parameters now says how many it takes,
  instead of that it cannot accept the source.

## 1.1.0 (2026-12-20)

### Added

- Source parameters of any type. In a method with several sources a parameter may be
  a scalar, an array or a nullable object; a parameter named like a target field fills
  it whole, ahead of a field of that name, through the usual copy, bridging and method
  lookup. A path into a nullable parameter reads through `?.`. A lone parameter
  without fields keeps its name, as `toToken(accessToken: string): Token`.
- A field of the very same declared object type on both sides passes through as it
  is, also as the elements of an array. A look-alike of another type still needs a
  method. This changes one existing case silently: a method such as
  `toAddress(source: Address): Address` that a same-typed field used to find by its
  types is no longer called; name it with `@map address = toAddress(address)` to keep
  it. The value is shared with the source, where the field used to be built fresh.

### Changed

- A method with several sources may take an array parameter; only a list target still
  requires one source. An array as the only source of an object target is a value used
  whole, as `toSummary(items: Item[]): Summary` with `@map count = countOf(items)`,
  where it used to be refused as a list method.

## 1.0.0 (2026-12-20)

The first stable release. Everything below is relative to 0.3.1.

### Breaking

- One rule grammar: `@map target = source`, `@map target = method(source)`,
  `@map target = Mapper.method(source)`, `@map . = method(.)` and `@ignore target`.
  `@convert` and `@delegate` are gone; each reports the rule that replaces it.
- A nested object or an array of objects is mapped by a mapping method or not at all;
  copying it by reference was never safe and is now an error.
- Requires TypeScript 6.0.2 or later for generation (`@typescript/typescript6`) and
  Node 22.12, 24 or 26. The editor plugin runs on TypeScript 5.0 or later.
- Vocabulary: a `@mapper` class is a mapper, an abstract method a mapping method, a
  concrete method a converter. The words contract and delegate no longer appear.

### Added

- A field with a different type finds the one method whose types fit, on this mapper
  or any other; ambiguity is an error naming the candidates.
- Source paths (`@map city = address.city`), flattening (`@map . = address`),
  constants (`@map kind = "user"`), defaults (`@default note = "none"`) and value
  mappings between literal unions (`@map Done = COMPLETED`).
- Update methods (`update(target, source): void`), several source parameters, inverse
  mappings (`@inverse toDto`) and `@ignore *`.
- Nested target paths (`@map address.city = city`) build the nested object from rules
  on its fields; in an update it is filled in place. `@inverse` mirrors them.
- `@patch` on an update method: an undefined source leaves the field alone, `null`
  clears it. An update between two arrays refills the target array in place.
- Rules without effect are errors: a rename to the same name, a flattening nothing
  reads from, an `@inverse` with nothing to mirror. A type pair nothing maps suggests
  the converter signature to write.
- `npm run bench` times five shapes: a flat object, an update, collections, a nested
  target and a union source. A property-based test generates random shapes and checks
  the result against the documented null and undefined rules under both
  `exactOptionalPropertyTypes` settings.
- `Set`, `Map` and record values are mapped in loops through three small helpers
  declared once per generated file, several times faster than the
  `Array.from`/`Object.fromEntries` forms.
- Conditional fields without new grammar: a method whose result is `undefined` or
  `null` leaves an optional target out, computed once, with or without
  `exactOptionalPropertyTypes`.
- Collections (`Set`, `Map`, records) mapped like arrays, tuples position by position,
  discriminated union sources mapped member by member, and class targets whose
  constructor takes the fields by name.
- Every bundler through unplugin: `mappergen/vite`, `esbuild`, `rollup`, `webpack`,
  `rspack` and `unplugin`. Plain `tsc` with `mappergen --emit`. Node hooks with
  `--import mappergen/register` (and `-r` for CommonJS loaders). A CommonJS build of
  the runtime, so `require('mappergen')` works, and `node10` resolution.
- An incremental generator (`createGenerator`) that reuses programs between builds.
- A language service plugin, `mappergen/language-service`, with errors, completion and
  rename inside rules.
- `mappergen --inspect [dir]` to read the generated code.
- Examples for plain Node, Prisma with TS:ED, and NestJS, and `npm run bench`, which
  times the generated code against a handwritten mapping of the same shape.

### Fixed

- A `null` in an array or in a field mapped by a method is kept when the target allows
  `null`, as it already was for a copied scalar; it no longer turns into `undefined` or
  drops an optional target that declares `| null`.
- A string constant with an escape JSON does not know, such as `"\q"`, is reported as a
  rule error instead of crashing the build.

- Ambient module declarations from the project's own `.d.ts` files are in scope.
- Properties of mapped types, such as Prisma payloads, resolve without a declaration.
- Errors about a rule point at the rule's line, not only at the method.

## 0.3.1 and earlier

See the [GitHub releases](https://github.com/Hoegsgaard/mappergen/releases).
