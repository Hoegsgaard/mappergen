import { dirname, resolve } from 'node:path';

import type TypeScript from '@typescript/typescript6';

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

export function loadProject(ts: typeof TypeScript, project: string): LoadedProject {
	const config = ts.readConfigFile(project, ts.sys.readFile);
	if (config.error) throw new Error(formatDiagnostics(ts, [config.error]));

	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(project));
	if (parsed.errors.length) throw new Error(formatDiagnostics(ts, parsed.errors));
	if (!(parsed.options.strictNullChecks ?? parsed.options.strict)) {
		throw new Error('strictNullChecks (or strict) must be enabled.');
	}
	if (parsed.projectReferences?.length) throw new Error('Project references are not supported.');

	const roots = parsed.fileNames;
	return { parsed, program: ts.createProgram(roots, parsed.options), roots };
}

/** Typecheck transformed modules in memory, including handwritten contracts and converters. */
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
