import Module from 'node:module';

import { createRuntimeHooks } from './hooks.js';

// `node --import mappergen/register app.ts`, also next to tsx. `-r mappergen/register` for
// CommonJS loaders lands in register.cts instead.
// MAPPERGEN_PROJECT names the tsconfig; the default is tsconfig.json in the working directory.
const project = process.env['MAPPERGEN_PROJECT'] ?? 'tsconfig.json';

// ESM imports go through Node's module hooks, which run on their own thread and generate there.
Module.register('./hooks-async.js', import.meta.url, { data: { project } });
// CommonJS goes through Module.prototype._compile, whichever loader compiled the TypeScript.
createRuntimeHooks(project).patchCommonJS();
