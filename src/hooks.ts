import { readFileSync, realpathSync } from 'node:fs';
import Module from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

import type { GeneratedMapper } from './compiler/model.js';
import { transpileGenerated } from './compiler/transpile.js';
import { createGenerator, type Generator } from './generate.js';

const SOURCE_FILE = /\.[cm]?tsx?$/;
type Format = 'commonjs' | 'module';

/** Serve generated mapper modules to a running Node process in place of the handwritten files. */
export interface RuntimeHooks {
	/** The generated module for a URL a load hook sees, or undefined when it is not a mapper file. */
	rewrite(url: string, context: Module.LoadHookContext): Module.LoadFnOutput | undefined;
	/** Feed CommonJS loaders that compile TypeScript themselves, such as ts-node, the generated code. */
	patchCommonJS(): void;
}

export function createRuntimeHooks(project: string): RuntimeHooks {
	let generator: Generator | undefined;
	let generated: Map<string, GeneratedMapper> | undefined;
	const compiled = new Map<string, string>();

	const realpath = (file: string): string => {
		try {
			return realpathSync.native(file);
		} catch {
			return file;
		}
	};

	const lookup = (file: string): GeneratedMapper | undefined => {
		if (!SOURCE_FILE.test(file)) return undefined;
		if (!generated) {
			generator = createGenerator(ts, resolve(project));
			generated = new Map(
				[...generator.generate()].map(([name, output]) => [realpath(name), output]),
			);
		}
		return generated.get(realpath(file));
	};

	const compile = (file: string, output: GeneratedMapper, format: Format): string => {
		const key = `${format}:${realpath(file)}`;
		let code = compiled.get(key);
		if (code === undefined) {
			code = transpileGenerated(ts, file, output, generator!.options, format);
			compiled.set(key, code);
		}
		return code;
	};

	const packageTypes = new Map<string, string | undefined>();
	/** The `type` of the nearest package.json, as Node reads it. */
	const packageType = (directory: string): string | undefined => {
		if (packageTypes.has(directory)) return packageTypes.get(directory);
		let type: string | undefined;
		try {
			type = (
				JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')) as { type?: string }
			).type;
		} catch {
			const parent = dirname(directory);
			type = parent === directory ? undefined : packageType(parent);
		}
		packageTypes.set(directory, type);
		return type;
	};

	/** Node's rule for a TypeScript file, unless a loader in front already decided. */
	const formatOf = (file: string, context: Module.LoadHookContext): Format => {
		const declared = String(context.format ?? '');
		if (declared.includes('commonjs')) return 'commonjs';
		if (declared.includes('module')) return 'module';
		if (/\.mts$/.test(file)) return 'module';
		if (/\.cts$/.test(file)) return 'commonjs';
		return packageType(dirname(file)) === 'module' ? 'module' : 'commonjs';
	};

	return {
		rewrite(url, context) {
			if (!url.startsWith('file:')) return undefined;
			const file = fileURLToPath(url);
			const output = lookup(file);
			if (!output) return undefined;
			const format = formatOf(file, context);
			return { format, source: compile(file, output, format), shortCircuit: true };
		},

		patchCommonJS() {
			const prototype = Module.prototype as unknown as {
				_compile(this: unknown, code: string, filename: string, ...rest: unknown[]): unknown;
			};
			const original = prototype._compile;
			prototype._compile = function (code, filename, ...rest) {
				const output = lookup(filename);
				return original.call(
					this,
					output ? compile(filename, output, 'commonjs') : code,
					filename,
					...rest,
				);
			};
		},
	};
}
