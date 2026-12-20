import { dirname, resolve } from 'node:path';

import type TypeScript from '@typescript/typescript6';

const EMPTY_FILES_LIST = 18002;

export interface LoadedProject {
	parsed: TypeScript.ParsedCommandLine;
	program: TypeScript.Program;
	roots: readonly string[];
}

export function assertCompilerVersion(ts: typeof TypeScript): void {
	if (
		ts.versionMajorMinor !== '6.0' ||
		!/^6\.0\.\d+$/.test(ts.version) ||
		Number(ts.version.split('.')[2]) < 2 ||
		typeof ts.createProgram !== 'function'
	) {
		throw new Error(
			`MapperGen requires TypeScript >=6.0.2 <6.1.0 Compiler API; received ${ts.version ?? 'unknown'}.`,
		);
	}
}

export function formatDiagnostics(
	ts: typeof TypeScript,
	diagnostics: readonly TypeScript.Diagnostic[],
): string {
	return ts.formatDiagnosticsWithColorAndContext(diagnostics, {
		getCanonicalFileName: (f) => f,
		getCurrentDirectory: () => process.cwd(),
		getNewLine: () => '\n',
	});
}

/** Load the project and pick out the files that can hold a mapper. */
export function loadProject(ts: typeof TypeScript, project: string): LoadedProject {
	const config = ts.readConfigFile(project, ts.sys.readFile);
	if (config.error) throw new Error(formatDiagnostics(ts, [config.error]));

	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(project));
	// An empty `files` list is how a solution-style tsconfig looks; the message below covers it.
	const errors = parsed.errors.filter((error) => error.code !== EMPTY_FILES_LIST);
	if (errors.length) throw new Error(formatDiagnostics(ts, errors));
	if (!parsed.fileNames.length) {
		throw new Error(
			parsed.projectReferences?.length
				? `${project} includes no source files of its own, only project references. Point MapperGen at the tsconfig that includes your source, such as tsconfig.app.json.`
				: `${project} includes no source files.`,
		);
	}
	if (!(parsed.options.strictNullChecks ?? parsed.options.strict)) {
		throw new Error('strictNullChecks (or strict) must be enabled.');
	}
	if (parsed.projectReferences?.length) throw new Error('Project references are not supported.');

	// Only files that can hold a mapper become roots; whatever they import follows. A text
	// scan is far cheaper than parsing, and a false hit costs no more than parsing one file.
	const roots = parsed.fileNames.filter(
		(file) => !file.endsWith('.d.ts') && /@map/.test(ts.sys.readFile(file) ?? ''),
	);
	return { parsed, program: ts.createProgram(roots, parsed.options), roots };
}

/** Typecheck transformed modules in memory, including handwritten mappers and converters. */
export function typecheckOutputs(
	ts: typeof TypeScript,
	parsed: TypeScript.ParsedCommandLine,
	roots: readonly string[],
	outputs: ReadonlyMap<string, string>,
): void {
	const host = ts.createCompilerHost(parsed.options);
	const originalRead = host.readFile.bind(host);
	const originalExists = host.fileExists.bind(host);
	host.readFile = (f) => outputs.get(resolve(f)) ?? originalRead(f);
	host.fileExists = (f) => outputs.has(resolve(f)) || originalExists(f);

	const validated = ts.createProgram(
		[...roots, ...outputs.keys()],
		{ ...parsed.options, noEmit: true },
		host,
	);
	const diagnostics = ts.getPreEmitDiagnostics(validated);
	if (diagnostics.length) throw new Error(formatDiagnostics(ts, diagnostics));
}
