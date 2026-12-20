# Prisma + TS:ED

A TS:ED service over a Prisma schema, with the mappers between Prisma's rows and the
decorated TS:ED models. Prisma rows carry `passwordHash` and the relation ids; the
output models carry what the API shows, and the create input gets what Prisma wants.

- [`prisma/schema.prisma`](prisma/schema.prisma): the schema.
- [`src/mappers/UserMapping.ts`](src/mappers/UserMapping.ts): a row with its relation to
  an output model, a list of them, and an update into an existing model.
- [`src/mappers/ExpenseMapping.ts`](src/mappers/ExpenseMapping.ts): cents to amounts, a
  Prisma enum to API values, dates to ISO strings, and an API input plus the owner's ids
  to a Prisma create input with `@ignore *`.
- [`src/repositories`](src/repositories) and [`src/controllers`](src/controllers): where
  the mappers are called.

## The stubs folder

[`stubs/`](stubs) stands in for `prisma generate` and the TS:ED packages, so that the
example typechecks in this repository without a database or those installs. The shapes
are the ones Prisma and TS:ED declare, cut down to what the example uses. In your own
project the real packages take their place: delete `stubs/` and its entry in
`tsconfig.json`, and write the row types with Prisma's payload helper, as the comment in
`UserMapping.ts` shows.

## Running it for real

TS:ED builds with `tsc` and runs with `node`, or develops with ts-node-dev or tsx. With
`tsc`, run `mappergen --emit` after it, pointed at the tsconfig the build uses. For
ts-node-dev add `-r mappergen/register`; for tsx add `--import mappergen/register`. Tests
with Vitest take the Vite plugin. See the
[build integration guide](../../docs/build-integration.md).
