import type { RspackPluginInstance } from '@rspack/core';

import type { MapperGenOptions } from './options.js';
import { plugin } from './plugin.js';

export type { MapperGenOptions } from './options.js';

/** Rspack: generate mappers in memory as modules are bundled. */
export function mapperGen(options: MapperGenOptions = {}): RspackPluginInstance {
	return plugin.rspack(options);
}
