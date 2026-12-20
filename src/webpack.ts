import type { WebpackPluginInstance } from 'webpack';

import type { MapperGenOptions } from './options.js';
import { plugin } from './plugin.js';

export type { MapperGenOptions } from './options.js';

/** webpack: generate mappers in memory as modules are bundled. */
export function mapperGen(options: MapperGenOptions = {}): WebpackPluginInstance {
	return plugin.webpack(options);
}
