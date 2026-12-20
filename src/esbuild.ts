import type { Plugin } from 'esbuild';

import type { MapperGenOptions } from './options.js';
import { plugin } from './plugin.js';

export type { MapperGenOptions } from './options.js';

/** esbuild: generate mappers in memory as modules are bundled. */
export function mapperGen(options: MapperGenOptions = {}): Plugin {
	return plugin.esbuild(options);
}
