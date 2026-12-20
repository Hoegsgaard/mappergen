# NestJS

A Nest module where the mapper is a provider like any other: no base class, no
decorator on the mapper, and the service takes it through constructor injection.

- [`src/users/user.mapping.ts`](src/users/user.mapping.ts): the mapper, with a mapping
  method for the record and one for the list, and the update that a PATCH handler uses.
- [`src/users/users.module.ts`](src/users/users.module.ts): `getMapper` as the provider's
  factory, so Nest hands out the generated instance.
- [`src/users/users.service.ts`](src/users/users.service.ts) and
  [`users.controller.ts`](src/users/users.controller.ts): where it is used.

## The stubs folder

[`stubs/`](stubs) stands in for `@nestjs/common`, so that the example typechecks in this
repository without the install. In your own project the real package takes its place:
delete `stubs/` and its entry in `tsconfig.json`.

## Running it for real

`nest build` compiles with `tsc` by default; run `mappergen --emit --project
tsconfig.build.json` after it, and `nest start` runs the result. With the webpack
builder, add `mapperGen()` from `mappergen/webpack` to the plugins in
`webpack.config.js` instead, and `nest start --watch` regenerates on every change. Jest
runs the source through ts-jest or SWC without a bundler; start it with `node --import
mappergen/register node_modules/.bin/jest`, or switch the test runner to Vitest and its
plugin. See the [build integration guide](../../docs/build-integration.md).
