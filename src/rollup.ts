import type { Plugin } from 'rollup';

import type { MapperGenOptions } from './options.js';
import { plugin } from './plugin.js';

export type { MapperGenOptions } from './options.js';

/** Rollup: generate mappers in memory as modules are bundled. */
export function mapperGen(options: MapperGenOptions = {}): Plugin {
	return plugin.rollup(options);
}
