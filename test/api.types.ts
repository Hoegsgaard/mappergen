import {
	createGenerator,
	generate,
	type GenerateOptions,
	type Generator,
} from 'mappergen/compiler';
import { mapperGen as esbuildMapperGen } from 'mappergen/esbuild';
import { mapperGen as rollupMapperGen } from 'mappergen/rollup';
import { mapperGen as webpackMapperGen } from 'mappergen/webpack';
import { mapperGen as rspackMapperGen } from 'mappergen/rspack';
import { mapperGen as unplugin } from 'mappergen/unplugin';
import { getMapper, type MapperClass } from 'mappergen';
import { mapperGen, type MapperGenOptions } from 'mappergen/vite';
import ts from '@typescript/typescript6';
import type { Plugin } from 'vite';

// Compile-only tests of the declarations consumers receive, including inference and rejection.
export function checkPublicTypes(
	mapper: MapperClass<{ toDto(source: { id: string }): { id: string } }>,
): void {
	// Arrange
	const instance = getMapper(mapper);

	// Act & Assert: assignments must compile; invalid calls must remain type errors.
	const id: string = instance.toDto({ id: '1' }).id;
	void id;
	// @ts-expect-error Source fields must match the mapper signature.
	instance.toDto({ id: 123 });
	// @ts-expect-error Unknown mapping methods are not accepted.
	instance.nonexistent();

	// Vite adapter options
	const options: MapperGenOptions = { project: 'tsconfig.json' };
	const plugin: Plugin = mapperGen(options);
	void plugin;
	// @ts-expect-error Unknown plugin options are not accepted.
	mapperGen({ projectFile: 'tsconfig.json' });

	// Compiler API and dependency callback
	const compilerOptions: GenerateOptions = {
		onDependencies(files) {
			files.map((file) => file.toUpperCase());
		},
	};
	const modules: Map<string, string> = generate(ts, 'tsconfig.json', compilerOptions);
	void modules;

	// Incremental generation and the other bundler entries
	const generator: Generator = createGenerator(ts, 'tsconfig.json');
	const written: string[] = generator.emit();
	const read: ReadonlySet<string> = generator.dependencies;
	void [written, read, generator.options.strict];
	void [
		esbuildMapperGen(options),
		rollupMapperGen(),
		webpackMapperGen(options),
		rspackMapperGen(),
		unplugin.farm,
	];
}
