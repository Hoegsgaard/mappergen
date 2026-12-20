# Build integration

How MapperGen plugs into a build beyond the [README](../README.md) setup. Generation
always happens in memory, from the handwritten mapper files; nothing is written into
the source tree.

## Entry points

| Import               | Use                                                                         |
| -------------------- | --------------------------------------------------------------------------- |
| `mappergen`          | `getMapper` in application code. CommonJS and ESM.                          |
| `mappergen/vite`     | `mapperGen` for Vite and Vitest.                                            |
| `mappergen/esbuild`  | `mapperGen` for esbuild.                                                    |
| `mappergen/rollup`   | `mapperGen` for Rollup.                                                     |
| `mappergen/webpack`  | `mapperGen` for webpack 5.                                                  |
| `mappergen/rspack`   | `mapperGen` for Rspack.                                                     |
| `mappergen/unplugin` | The [unplugin](https://unplugin.unjs.io) instance behind them, for others.  |
| `mappergen/register` | A Node hook for tsx, ts-node-dev and Node's own TypeScript support.         |
| `mappergen/compiler` | `generate`, `generateWithMaps` and `createGenerator`, for your own tooling. |
| `mappergen`, the CLI | `--validate` to check, `--emit` to complete a `tsc` build.                  |

Importing the main package does not load the compiler or any bundler.

## Bundlers

One plugin serves every bundler. It generates the mappers when the build starts and
hands the generated module out in place of the handwritten file, so later plugins and
loaders see ordinary TypeScript.

```ts
// vite.config.ts, also read by Vitest
import { mapperGen } from 'mappergen/vite';
export default { plugins: [mapperGen()] };

// esbuild
import { mapperGen } from 'mappergen/esbuild';
await build({ entryPoints: ['src/main.ts'], bundle: true, plugins: [mapperGen()] });

// rollup.config.js: MapperGen first, then the plugin that compiles TypeScript
import { mapperGen } from 'mappergen/rollup';
export default { plugins: [mapperGen(), typescript()] };

// webpack.config.js and rspack.config.js
import { mapperGen } from 'mappergen/webpack';
export default {
	plugins: [mapperGen()],
	module: { rules: [{ test: /\.ts$/, loader: 'ts-loader' }] },
};
```

`project` names the tsconfig of the mapping project: `mapperGen({ project: 'tsconfig.app.json' })`.
It is read relative to the Vite root, and otherwise relative to the working directory.

Rollup and webpack do not compile TypeScript themselves; whatever does so in your
build keeps doing it, after MapperGen. In webpack and Rspack the plugin registers a
loader that runs before the rules in your configuration.

A mapping error fails the build with the file, line and message, and the development
server keeps reporting it until the mapper or the model is fixed. Nothing stale is
served in the meantime.

## Vitest

Vitest reads `vite.config.ts` unless a separate `vitest.config.ts` overrides it. If
you use a separate configuration, add `mapperGen()` there too, or merge it with your
Vite configuration. With `unplugin-swc` or another compiling plugin the order in the
`plugins` array does not matter: MapperGen is a `pre` plugin and runs first.

## Plain tsc

`tsc` compiles the handwritten mapper file as it is, so its output has no method
bodies. `mappergen --emit` completes it afterwards:

```sh
tsc -p tsconfig.build.json && mappergen --project tsconfig.build.json --emit
```

It compiles the generated mapper modules with the project's own compiler options,
writes them into the `outDir` where `tsc` put the handwritten versions, and points
their source maps at the handwritten files. Only mapper files are written; the rest
of the output is untouched. A tsconfig with `noEmit` is refused, with a pointer to the
one the build uses.

## Reading the generated code

`mappergen --inspect` prints the generated TypeScript for every mapper file, and
`mappergen --inspect generated/` writes it under that folder, laid out like the
project. It is there to read, in a review or when a rule does not do what you
expected; no build reads it, so it belongs in `.gitignore` or nowhere at all.

## Node without a bundler

For a process that runs TypeScript directly, `mappergen/register` generates the
mappers when the process starts and serves them to the module loader in memory:

```sh
node --import mappergen/register src/main.ts          # Node 22.18+ or --experimental-strip-types
tsx --import mappergen/register src/main.ts
node --import tsx --import mappergen/register src/main.ts
ts-node-dev --respawn -r mappergen/register src/main.ts
```

`--import` is for ESM-capable loaders, `-r` for CommonJS loaders such as ts-node and
ts-node-dev; both read `MAPPERGEN_PROJECT` for a tsconfig other than `tsconfig.json`
in the working directory. A mapping error ends the start with the message. Stack
traces point at the handwritten lines when source maps are enabled, as tsx and
ts-node-dev do by default.

## Which files are read

MapperGen reads the tsconfig named by `project` and takes the files it includes that
mention `@mapper` as the mapping project. Only those files and what they import are
analyzed and typechecked, so a large application costs no more than its mappers. A
mapper named across files, as in `@map owner = UserMapping.toDto(owner)`, has to be
among them.

A root `tsconfig.json` that only references other configs includes no files of its
own; point `project` at the config that does, such as `tsconfig.app.json`. A
dedicated config that includes only the mapper files still works, and is not needed.

In development the plugin regenerates when a file it read changes, or when a source
file is added or removed; a change elsewhere in the project costs nothing. Parsed
files and the previous program are reused, so regeneration takes a fraction of the
first run. Restart the development server after changing compiler settings or
installed dependencies.

## Plugin order

Place `mapperGen()` before other `enforce: 'pre'` plugins that transform mapper
files. Generation analyzes source files on disk; it rejects an earlier
transformation rather than overwriting it. Plugins that run afterwards receive the
generated code. For SSR, the Vite plugin bundles the small runtime helper; the
compiler is not needed to execute that bundle.

## CommonJS and module resolution

CommonJS projects are supported: `require('mappergen')` loads a CommonJS build of the
runtime, and `module: node16`, `nodenext`, `commonjs` with `node10` resolution and
`bundler` resolution all resolve the package and its types. Generated imports of other
mappers are spelled the way the file spells its own relative imports, with the `.js`
extension, the `.ts` extension or none, so they resolve wherever those do.

`moduleResolution: node10` is deprecated in TypeScript 6 and stops working in
TypeScript 7. MapperGen's analysis does not report the deprecation; the project's own
compiler does.

## TypeScript versions

Analysis uses `@typescript/typescript6` (6.0.2 or later), independently of the
application's own compiler. Mapper files and imported models must be readable by that
compiler, even when the application uses TypeScript 5 or 7. TypeScript 7's unstable
API is not used; see [Microsoft's compatibility guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).

After generation, only the mapper files are typechecked, with the project's options
as TypeScript 6 reads them. Where TypeScript 6 defaults differ, such as `strict`
being on unless set, the rest of the project answers to its own compiler alone.

TypeScript project references are not supported.

## Platforms

Node.js 22.12+ (22.x), 24.x and 26.x are supported. CI verifies the minimum and
latest version of each line on Linux, and Node 24 on Windows and macOS, as well as the
latest TypeScript 6. Other combinations of a supported Node line and platform are
expected to work; please
[report](https://github.com/Hoegsgaard/mappergen/issues) any that do not.
