import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from '@typescript/typescript6';
import { build as esbuild } from 'esbuild';
import { rollup, type Plugin as RollupPlugin } from 'rollup';
import webpack from 'webpack';
import { rspack } from '@rspack/core';
import { createGenerator, generate } from 'mappergen/compiler';
import { mapperGen as forEsbuild } from '../dist/esbuild.js';
import { mapperGen as forRollup } from '../dist/rollup.js';
import { mapperGen as forWebpack } from '../dist/webpack.js';
import { mapperGen as forRspack } from '../dist/rspack.js';

const packageRoot = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const tsc6 = join(packageRoot, 'node_modules/@typescript/typescript6/bin/tsc6');
const cli = join(packageRoot, 'dist/cli.js');

const MODELS = `export interface Row { id: string; name: string; secret: string }
export interface Dto { id: string; name: string }
`;
const mapper = (models: string) => `import { getMapper } from 'mappergen';
import type { Row, Dto } from '${models}';
/** @mapper */
export abstract class UserMapping {
  abstract toDto(source: Row): Dto;
}
export const userMapping = getMapper(UserMapping);
`;
const entry = (ext: string) => `import { userMapping } from './UserMapping${ext}';
export const result = userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' });
`;
const EXPECTED = { id: '1', name: 'Ada' };

interface ProjectOptions {
	type?: 'module' | 'commonjs';
	compilerOptions?: Record<string, unknown>;
	include?: string[];
	files: Record<string, string>;
	/** Packages from this repository's node_modules the project needs to resolve. */
	link?: string[];
}

/** A temporary project that resolves mappergen and the named packages, removed when the test ends. */
function project(t: TestContext, options: ProjectOptions) {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mappergen-integration-')));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, 'node_modules'));
	symlinkSync(packageRoot, join(dir, 'node_modules/mappergen'), 'junction');
	for (const name of options.link ?? []) {
		mkdirSync(dirname(join(dir, 'node_modules', name)), { recursive: true });
		symlinkSync(
			join(packageRoot, 'node_modules', name),
			join(dir, 'node_modules', name),
			'junction',
		);
	}
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: options.type ?? 'module' }));
	const tsconfig = join(dir, 'tsconfig.json');
	writeFileSync(
		tsconfig,
		JSON.stringify({
			compilerOptions: {
				strict: true,
				target: 'ES2022',
				module: 'NodeNext',
				moduleResolution: 'NodeNext',
				types: [],
				outDir: 'dist',
				...options.compilerOptions,
			},
			include: options.include ?? ['*.ts'],
		}),
	);
	for (const [name, text] of Object.entries(options.files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	return { dir, tsconfig };
}

// Node strips types on its own from 22.18 and 23.6; older versions need the flag.
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number) as [number, number];
const stripTypesFlag =
	nodeMajor > 23 || (nodeMajor === 23 && nodeMinor >= 6) || (nodeMajor === 22 && nodeMinor >= 18)
		? []
		: ['--experimental-strip-types'];

const posix = (path: string) => path.replaceAll('\\', '/');

const run = (file: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
	execFileSync(file, args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, ...env },
	});

const importCode = (code: string) =>
	import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

/** What a bundler without TypeScript support needs around MapperGen: a resolver and a type stripper. */
function stripTypes(): RollupPlugin {
	return {
		name: 'test-strip-types',
		resolveId(source, importer) {
			if (source === 'mappergen') return join(packageRoot, 'dist/runtime.js');
			if (!source.startsWith('.') || !importer) return null;
			const base = resolve(dirname(importer), source).replace(/\.js$/, '');
			return [base + '.ts', base].find((candidate) => existsSync(candidate)) ?? null;
		},
		transform(code, id) {
			if (!id.endsWith('.ts')) return null;
			return {
				code: ts.transpileModule(code, {
					compilerOptions: {
						target: ts.ScriptTarget.ESNext,
						module: ts.ModuleKind.ESNext,
						verbatimModuleSyntax: true,
					},
				}).outputText,
				map: null,
			};
		},
	};
}

test('esbuild bundles generated mappers and fails the build on a mapping error', async (t) => {
	// Arrange
	const p = project(t, {
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.js'),
			'entry.ts': entry('.js'),
		},
	});
	const bundle = () =>
		esbuild({
			absWorkingDir: p.dir,
			entryPoints: [join(p.dir, 'entry.ts')],
			bundle: true,
			format: 'esm',
			platform: 'node',
			write: false,
			logLevel: 'silent',
			plugins: [forEsbuild({ project: p.tsconfig })],
		});

	// Act
	const built = await bundle();
	const module = await importCode(built.outputFiles[0]!.text);

	// Assert
	assert.deepEqual(module.result, EXPECTED);

	// Arrange: a target nothing maps.
	writeFileSync(
		join(p.dir, 'models.ts'),
		MODELS.replace('name: string }', 'name: string; missing: number }'),
	);

	// Act & Assert
	await assert.rejects(bundle(), /Unmapped target 'missing'/);
});

test('Rollup serves generated mappers to the plugins after it', async (t) => {
	// Arrange
	const p = project(t, {
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.js'),
			'entry.ts': entry('.js'),
		},
	});

	// Act
	const bundle = await rollup({
		input: join(p.dir, 'entry.ts'),
		plugins: [forRollup({ project: p.tsconfig }), stripTypes()],
		onwarn() {},
	});
	const { output } = await bundle.generate({ format: 'es' });
	await bundle.close();
	const module = await importCode(output[0].code);

	// Assert
	assert.deepEqual(module.result, EXPECTED);
});

const STRIP_LOADER = `const ts = require('@typescript/typescript6');
module.exports = function (source) {
  return ts.transpileModule(source, { compilerOptions: { target: 99, module: 99, verbatimModuleSyntax: true } }).outputText;
};
`;

test('webpack transforms mapper files before its own loaders', async (t) => {
	// Arrange
	const p = project(t, {
		link: ['@typescript/typescript6'],
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.js'),
			'entry.ts': entry('.js'),
			'strip-loader.cjs': STRIP_LOADER,
		},
	});

	// Act
	await new Promise<void>((done, fail) => {
		webpack(
			{
				mode: 'development',
				context: p.dir,
				entry: './entry.ts',
				target: 'node',
				devtool: false,
				output: {
					path: join(p.dir, 'out'),
					filename: 'bundle.cjs',
					library: { type: 'commonjs2' },
				},
				resolve: { extensions: ['.ts', '.js'], extensionAlias: { '.js': ['.ts', '.js'] } },
				module: { rules: [{ test: /\.ts$/, loader: join(p.dir, 'strip-loader.cjs') }] },
				plugins: [forWebpack({ project: p.tsconfig })],
			},
			(error, stats) => {
				if (error) fail(error);
				else if (stats?.hasErrors()) fail(new Error(stats.toString()));
				else done();
			},
		);
	});
	const module = createRequire(import.meta.url)(join(p.dir, 'out/bundle.cjs'));

	// Assert
	assert.deepEqual(module.result, EXPECTED);
});

test('Rspack transforms mapper files before its own loaders', async (t) => {
	// Arrange
	const p = project(t, {
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.js'),
			'entry.ts': entry('.js'),
		},
	});

	// Act
	await new Promise<void>((done, fail) => {
		rspack(
			{
				mode: 'development',
				context: p.dir,
				entry: './entry.ts',
				target: 'node',
				devtool: false,
				output: {
					path: join(p.dir, 'out'),
					filename: 'bundle.cjs',
					library: { type: 'commonjs2' },
				},
				resolve: { extensions: ['.ts', '.js'], extensionAlias: { '.js': ['.ts', '.js'] } },
				module: {
					rules: [
						{
							test: /\.ts$/,
							loader: 'builtin:swc-loader',
							options: { jsc: { parser: { syntax: 'typescript' } } },
						},
					],
				},
				plugins: [forRspack({ project: p.tsconfig })],
			},
			(error, stats) => {
				if (error) fail(error);
				else if (stats?.hasErrors()) fail(new Error(stats.toString()));
				else done();
			},
		);
	});
	const module = createRequire(import.meta.url)(join(p.dir, 'out/bundle.cjs'));

	// Assert
	assert.deepEqual(module.result, EXPECTED);
});

for (const order of ['swc.vite(), mapperGen()', 'mapperGen(), swc.vite()']) {
	test(`Vitest with unplugin-swc runs generated mappers, plugins ordered ${order}`, (t) => {
		// Arrange
		const p = project(t, {
			link: ['vitest', 'unplugin-swc'],
			files: {
				'models.ts': MODELS,
				'UserMapping.ts': mapper('./models.js'),
				'user.test.ts': `import { expect, test } from 'vitest';
import { userMapping } from './UserMapping.js';
test('maps', () => {
  expect(userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' })).toEqual({ id: '1', name: 'Ada' });
});
`,
				'vitest.config.ts': `import swc from 'unplugin-swc';
import { mapperGen } from 'mappergen/vite';
export default { plugins: [${order}], test: { include: ['*.test.ts'] } };
`,
			},
		});

		// Act
		const output = run(
			process.execPath,
			[join(packageRoot, 'node_modules/vitest/vitest.mjs'), 'run', '--root', p.dir],
			p.dir,
		);

		// Assert
		assert.match(output, /1 passed/);
	});
}

test('node --import mappergen/register serves generated mappers to ESM imports and to require()', (t) => {
	// Arrange: Node's own TypeScript support, in a module package and in a CommonJS one.
	const esm = project(t, {
		compilerOptions: { rewriteRelativeImportExtensions: true },
		include: ['models.ts', 'UserMapping.ts'],
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.ts'),
			'main.ts': `import { userMapping } from './UserMapping.ts';
console.log(JSON.stringify(userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' })));
`,
		},
	});
	const cjs = project(t, {
		type: 'commonjs',
		compilerOptions: {
			module: 'Node16',
			moduleResolution: 'Node16',
			rewriteRelativeImportExtensions: true,
		},
		include: ['models.ts', 'UserMapping.ts'],
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models.ts'),
			'main.ts': `const { userMapping } = require('./UserMapping.ts');
console.log(JSON.stringify(userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' })));
`,
		},
	});

	// Act
	const fromEsm = run(
		process.execPath,
		[...stripTypesFlag, '--import', 'mappergen/register', 'main.ts'],
		esm.dir,
	);
	const fromCjs = run(
		process.execPath,
		[...stripTypesFlag, '--import', 'mappergen/register', 'main.ts'],
		cjs.dir,
	);
	const preloaded = run(
		process.execPath,
		[...stripTypesFlag, '-r', 'mappergen/register', 'main.ts'],
		cjs.dir,
	);

	// Assert
	assert.deepEqual(JSON.parse(fromEsm), EXPECTED);
	assert.deepEqual(JSON.parse(fromCjs), EXPECTED);
	assert.deepEqual(JSON.parse(preloaded), EXPECTED);
});

test('the register hook works with tsx in front of it or behind it', (t) => {
	// Arrange
	const p = project(t, {
		link: ['tsx'],
		compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
		files: {
			'models.ts': MODELS,
			'UserMapping.ts': mapper('./models'),
			'main.ts': `import { userMapping } from './UserMapping';
console.log(JSON.stringify(userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' })));
`,
		},
	});

	// Act
	const behind = run(
		process.execPath,
		['--import', 'tsx', '--import', 'mappergen/register', 'main.ts'],
		p.dir,
	);
	const inFront = run(
		process.execPath,
		['--import', 'mappergen/register', '--import', 'tsx', 'main.ts'],
		p.dir,
	);

	// Assert
	assert.deepEqual(JSON.parse(behind), EXPECTED);
	assert.deepEqual(JSON.parse(inFront), EXPECTED);
});

test('the register hook reports mapping errors and keeps stack traces on the handwritten lines', (t) => {
	// Arrange
	const source = `import { getMapper } from 'mappergen';
/** @mapper */
export abstract class SensorMapping {
  abstract first(source: { id: string }): { id: string };
  /** @map reading = convert(reading) */
  abstract second(source: { reading: string }): { reading: number };
  protected convert(value: string): number {
    throw new Error('Invalid reading: ' + value);
  }
}
export const mapping = getMapper(SensorMapping);
`;
	const p = project(t, {
		compilerOptions: { rewriteRelativeImportExtensions: true },
		include: ['SensorMapping.ts'],
		files: {
			'SensorMapping.ts': source,
			'main.ts': `import { mapping } from './SensorMapping.ts';
try { mapping.second({ reading: 'x' }); } catch (error) { console.log((error as Error).stack); }
`,
		},
	});
	const throwLine = source.split('\n').findIndex((line) => line.includes('throw new Error')) + 1;

	// Act
	const stack = run(
		process.execPath,
		[...stripTypesFlag, '--enable-source-maps', '--import', 'mappergen/register', 'main.ts'],
		p.dir,
	);

	// Assert
	assert.match(stack, new RegExp(`SensorMapping\\.ts:${throwLine}:`));

	// Arrange: a mapping error.
	writeFileSync(
		join(p.dir, 'SensorMapping.ts'),
		source.replace('{ reading: number }', '{ reading: number; missing: boolean }'),
	);

	// Act & Assert
	assert.throws(
		() =>
			run(
				process.execPath,
				[...stripTypesFlag, '--import', 'mappergen/register', 'main.ts'],
				p.dir,
			),
		(error: { stderr?: string }) => /Unmapped target 'missing'/.test(error.stderr ?? ''),
	);
});

test('mappergen --emit completes a tsc build in place, with source maps to the handwritten file', (t) => {
	// Arrange: a CommonJS project built by tsc, whose output lacks the implementations.
	const p = project(t, {
		type: 'commonjs',
		compilerOptions: {
			module: 'Node16',
			moduleResolution: 'Node16',
			sourceMap: true,
			rootDir: 'src',
		},
		include: ['src/**/*.ts'],
		files: { 'src/models.ts': MODELS, 'src/mappers/UserMapping.ts': mapper('../models.js') },
	});
	run(process.execPath, [tsc6, '-p', 'tsconfig.json'], p.dir);
	const check = `const { userMapping } = require('./dist/mappers/UserMapping.js');
console.log(JSON.stringify(userMapping.toDto({ id: '1', name: 'Ada', secret: 'hidden' })));`;
	writeFileSync(join(p.dir, 'check.cjs'), check);
	assert.throws(
		() => run(process.execPath, ['check.cjs'], p.dir),
		(error: { stderr?: string }) => /has not been generated/.test(error.stderr ?? ''),
	);

	// Act
	const output = run(process.execPath, [cli, '--project', 'tsconfig.json', '--emit'], p.dir);
	const result = run(process.execPath, ['check.cjs'], p.dir);

	// Assert
	assert.match(output, /Wrote 2 file\(s\)/);
	assert.deepEqual(JSON.parse(result), EXPECTED);
	const map = JSON.parse(readFileSync(join(p.dir, 'dist/mappers/UserMapping.js.map'), 'utf8'));
	assert.ok(map.sources.some((file: string) => file.endsWith('src/mappers/UserMapping.ts')));
	assert.equal(existsSync(join(p.dir, 'src/mappers/UserMapping.generated.ts')), false);

	// Arrange: a tsconfig that does not emit.
	writeFileSync(
		join(p.dir, 'tsconfig.check.json'),
		JSON.stringify({ extends: './tsconfig.json', compilerOptions: { noEmit: true } }),
	);

	// Act & Assert
	assert.throws(
		() => run(process.execPath, [cli, '--project', 'tsconfig.check.json', '--emit'], p.dir),
		(error: { stderr?: string }) => /has noEmit; point --project/.test(error.stderr ?? ''),
	);
});

test('a generator picks up model changes between generations and reports what it read', (t) => {
	// Arrange
	const p = project(t, { files: { 'models.ts': MODELS, 'UserMapping.ts': mapper('./models.js') } });
	const generator = createGenerator(ts, p.tsconfig);
	const file = join(p.dir, 'UserMapping.ts');

	// Act
	const first = generator.generate().get(file)?.code ?? '';
	writeFileSync(
		join(p.dir, 'models.ts'),
		MODELS.replace('Dto { id: string; name: string }', 'Dto { id: string }'),
	);
	const second = generator.generate().get(file)?.code ?? '';
	const third = generator.generate().get(file)?.code ?? '';

	// Assert
	assert.match(first, /target\["name"\]|"name": source\["name"\]/);
	assert.doesNotMatch(second, /"name"/);
	assert.equal(second, third);
	const dependencies = new Set([...generator.dependencies].map(posix));
	assert.ok(dependencies.has(posix(join(p.dir, 'models.ts'))));
	assert.ok(dependencies.has(posix(file)));
	assert.equal(generator.options.strict, true);
});

test('generated imports follow the spelling of the file they land in', (t) => {
	// Arrange: an extensionless import under bundler resolution, and a .ts import.
	const user = `export interface UserModel { id: string; secret: string }
export class UserPublicModel { id!: string }
/** @mapper */
export abstract class UserMapping { abstract toUser(source: UserModel): UserPublicModel; }`;
	const sensor = (ext: string) => `import type { UserModel, UserPublicModel } from './User${ext}';
/** @mapper */
export abstract class SensorMapping {
  abstract toDto(source: { owner: UserModel }): { owner: UserPublicModel };
}`;
	const extensionless = project(t, {
		compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
		files: { 'User.ts': user, 'Sensor.ts': sensor('') },
	});
	const withTs = project(t, {
		compilerOptions: {
			module: 'ESNext',
			moduleResolution: 'Bundler',
			allowImportingTsExtensions: true,
			noEmit: true,
		},
		files: { 'User.ts': user, 'Sensor.ts': sensor('.ts') },
	});

	// Act
	const plain =
		generate(ts, extensionless.tsconfig).get(join(extensionless.dir, 'Sensor.ts')) ?? '';
	const typed = generate(ts, withTs.tsconfig).get(join(withTs.dir, 'Sensor.ts')) ?? '';

	// Assert
	assert.match(plain, /from "\.\/User";/);
	assert.match(typed, /from "\.\/User\.ts";/);
});
