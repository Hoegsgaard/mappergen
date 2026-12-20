import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from '@typescript/typescript6';
import { generate } from 'mappergen/compiler';

export interface Fixture {
	dir: string;
	project: string;
}

const compilerDefaults = {
	strict: true,
	target: 'ES2022',
	module: 'NodeNext',
	moduleResolution: 'NodeNext',
	types: [],
	outDir: 'dist',
};

/** A temporary project with a single mapper file, Mapper.ts, removed when the test ends. */
export function fixture(
	t: TestContext,
	mapper: string,
	compilerOptions: Record<string, unknown> = {},
): Fixture & { source: string } {
	const dir = mkdtempSync(join(tmpdir(), 'mappergen-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
	const project = join(dir, 'tsconfig.json');
	writeFileSync(
		project,
		JSON.stringify({
			compilerOptions: { ...compilerDefaults, ...compilerOptions },
			include: ['*.ts'],
		}),
	);
	const source = join(dir, 'Mapper.ts');
	writeFileSync(source, mapper);
	return { dir, project, source };
}

// Unlike fixture(), this links the package: a call into another mapper makes the
// generator inject an import of `mappergen`, which then has to resolve.
export function mappers(
	t: TestContext,
	files: Record<string, string>,
	compilerOptions: Record<string, unknown> = {},
	include: readonly string[] = ['*.ts'],
	packageJson: Record<string, unknown> = { type: 'module' },
): Fixture {
	const dir = mkdtempSync(join(tmpdir(), 'mappergen-cross-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const packageRoot = dirname(
		dirname(fileURLToPath(new URL('../../dist/runtime.js', import.meta.url))),
	);
	mkdirSync(join(dir, 'node_modules'));
	symlinkSync(packageRoot, join(dir, 'node_modules/mappergen'), 'junction');
	writeFileSync(join(dir, 'package.json'), JSON.stringify(packageJson));
	const project = join(dir, 'tsconfig.json');
	writeFileSync(
		project,
		JSON.stringify({
			compilerOptions: { ...compilerDefaults, ...compilerOptions },
			include,
		}),
	);
	for (const [name, source] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), source);
	}
	return { dir, project };
}

/** Generate, compile and load one emitted module as a consumer would. */
export async function executeFile(f: Fixture, emitted: string) {
	const parsed = ts.parseJsonConfigFileContent(
		ts.readConfigFile(f.project, ts.sys.readFile).config,
		ts.sys,
		f.dir,
	);
	const compiled = generate(ts, f.project);
	const host = ts.createCompilerHost(parsed.options);
	const read = host.readFile.bind(host);
	host.readFile = (file) => compiled.get(resolve(file)) ?? read(file);
	const program = ts.createProgram(parsed.fileNames, parsed.options, host);
	assert.equal(ts.getPreEmitDiagnostics(program).length, 0);
	assert.equal(program.emit().emitSkipped, false);
	return import(pathToFileURL(join(f.dir, 'dist', emitted)).href);
}

/** Generate, compile and instantiate the `Mapper` class of a single-file fixture. */
export async function execute(f: Fixture) {
	const module = await executeFile(f, 'Mapper.js');
	return new module.Mapper();
}
