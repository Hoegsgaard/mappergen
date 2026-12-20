import type { Plugin } from 'vite';

import type { MapperGenOptions } from './options.js';
import { plugin } from './plugin.js';

export type { MapperGenOptions } from './options.js';

/** Vite and Vitest: generate mappers in memory as modules are served or bundled. */
export function mapperGen(options: MapperGenOptions = {}): Plugin {
	return plugin.vite(options);
}
