import type Module from 'node:module';

import { createRuntimeHooks, type RuntimeHooks } from './hooks.js';

// Runs on Node's hooks thread: generates on its own and answers for the mapper files.
let hooks: RuntimeHooks | undefined;

export function initialize(data: { project: string }): void {
	hooks = createRuntimeHooks(data.project);
}

export const load: Module.LoadHook = (url, context, nextLoad) =>
	hooks!.rewrite(url, context) ?? nextLoad(url, context);
