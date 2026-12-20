# MapperGen documentation

Start with the [README](../README.md) for installation and a first mapper. The rest:

- [Mapping rules reference](mapping-rules.md): every rule and type MapperGen handles,
  with nested objects, lists and collections, null and undefined, class targets,
  value mappings, update methods, several sources, inverse mappings and union sources.
- [Build integration](build-integration.md): every bundler, Vitest, plain `tsc`, tsx
  and ts-node-dev, CommonJS, which files are read, supported Node and TypeScript
  versions.
- [Editor support](editor-support.md): the language service plugin, with errors,
  completion and rename inside rules.
- [Troubleshooting](troubleshooting.md): every build error and what to change.
- [How MapperGen compares](comparison.md): against handwritten mapping, AutoMapper
  TypeScript and ts-mapstruct, with a benchmark.
- [Migrating from AutoMapper TypeScript](migrating-from-automapper.md): concept by
  concept.
- [Maintainer release guide](maintenance.md): how releases are made.

Examples, each typechecked and validated by `npm run verify`:

- [`examples/basic`](../examples/basic): plain Node, no framework. Nested objects,
  arrays, a class target, a list mapping method and calls across mappers.
- [`examples/prisma-tsed`](../examples/prisma-tsed): Prisma rows to TS:ED models, a
  Prisma enum to API values, an update, and an API input to a Prisma create input.
- [`examples/nest`](../examples/nest): the mapper as a NestJS provider.

Searching: GitHub's search box covers this folder, and every error message in the
troubleshooting table is quoted as the build prints it, so pasting the message finds
the row.
