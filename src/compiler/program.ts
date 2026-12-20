import { dirname, resolve } from 'node:path';

import type TypeScript from '@typescript/typescript6';
import type { SourceMap } from 'magic-string';

import type { GeneratedMapper } from './model.js';
import { INLINE_SOURCE_MAP, chainSourceMap, inlineSourceMap } from './transpile.js';

const EMPTY_FILES_LIST = 18002;
const INVALID_IGNORE_DEPRECATIONS = 5103;

export interface LoadedProject {
	parsed: TypeScript.ParsedCommandLine;
	program: TypeScript.Program;
	/** The files that can hold a mapper. */
	roots: readonly string[];
	/** The project's own declaration files, in the program for the ambient modules they declare. */
	declarations: readonly string[];
}

interface CachedFile {
	text: string;
	file: TypeScript.SourceFile;
}

/** What one generation leaves for the next: parsed files and the programs to reuse. */
export interface ProjectCache {
	files: Map<string, CachedFile>;
	program?: TypeScript.Program;
	validation?: TypeScript.Program;
}

export function createProjectCache(): ProjectCache {
	return { files: new Map() };
}

/** A host that hands back the same source file while its text is unchanged, so programs can reuse it. */
function createHost(
	ts: typeof TypeScript,
	options: TypeScript.CompilerOptions,
	cache: ProjectCache | undefined,
): TypeScript.CompilerHost {
	const host = ts.createCompilerHost(options);
	if (!cache) return host;
	host.getSourceFile = (fileName, languageVersion) => {
		const text = host.readFile(fileName);
		if (text === undefined) return undefined;
		const cached = cache.files.get(fileName);
		if (cached?.text === text) return cached.file;
		const file = ts.createSourceFile(fileName, text, languageVersion);
		cache.files.set(fileName, { text, file });
		return file;
	};
	return host;
}

export function assertCompilerVersion(ts: typeof TypeScript): void {
	const [major, minor, patch] = (ts.version ?? '').split('.').map(Number);
	const supported = major === 6 && (minor! > 0 || patch! >= 2);
	if (!supported || typeof ts.createProgram !== 'function') {
		throw new Error(
			`MapperGen requires the TypeScript 6 Compiler API, 6.0.2 or later; received ${ts.version ?? 'unknown'}.`,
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
export function loadProject(
	ts: typeof TypeScript,
	project: string,
	cache?: ProjectCache,
): LoadedProject {
	const config = ts.readConfigFile(project, ts.sys.readFile);
	if (config.error) throw new Error(formatDiagnostics(ts, [config.error]));

	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(project));
	// An empty `files` list is how a solution-style tsconfig looks; the message below covers it.
	// Deprecated options are the project's own compiler's business: this one only analyzes.
	const errors = parsed.errors.filter(
		(error) => error.code !== EMPTY_FILES_LIST && error.code !== INVALID_IGNORE_DEPRECATIONS,
	);
	if (errors.length) throw new Error(formatDiagnostics(ts, errors));
	parsed.options.ignoreDeprecations = '6.0';
	if (!parsed.fileNames.length) {
		throw new Error(
			parsed.projectReferences?.length
				? `${project} includes no source files of its own, only project references. Point MapperGen at the tsconfig that includes your source, such as tsconfig.app.json.`
				: `${project} includes no source files.`,
		);
	}
	if (!(parsed.options.strictNullChecks ?? parsed.options.strict)) {
		throw new Error(
			`${project} has strictNullChecks off. MapperGen tells null and undefined apart, so enable strictNullChecks or strict.`,
		);
	}
	if (parsed.projectReferences?.length)
		throw new Error(
			`${project} uses project references, which MapperGen does not follow. Point it at the tsconfig that includes your source files.`,
		);

	// Only files that can hold a mapper become roots; whatever they import follows. A text
	// scan is far cheaper than parsing, and a false hit costs no more than parsing one file.
	const roots = parsed.fileNames.filter(
		(file) => !file.endsWith('.d.ts') && /@map/.test(ts.sys.readFile(file) ?? ''),
	);
	const declarations = parsed.fileNames.filter((file) => file.endsWith('.d.ts'));
	const program = ts.createProgram(
		[...roots, ...declarations],
		parsed.options,
		createHost(ts, parsed.options, cache),
		cache?.program,
	);
	if (cache) cache.program = program;
	return { parsed, program, roots, declarations };
}

/** A host that serves the generated code in place of the handwritten mapper files. */
function createOutputHost(
	ts: typeof TypeScript,
	options: TypeScript.CompilerOptions,
	outputs: ReadonlyMap<string, string>,
	cache: ProjectCache | undefined,
): TypeScript.CompilerHost {
	const host = createHost(ts, options, cache);
	const originalRead = host.readFile.bind(host);
	const originalExists = host.fileExists.bind(host);
	host.readFile = (f) => outputs.get(resolve(f)) ?? originalRead(f);
	host.fileExists = (f) => outputs.has(resolve(f)) || originalExists(f);
	return host;
}

/** Typecheck transformed modules in memory, including handwritten mappers and converters. */
export function typecheckOutputs(
	ts: typeof TypeScript,
	parsed: TypeScript.ParsedCommandLine,
	roots: readonly string[],
	outputs: ReadonlyMap<string, string>,
	cache?: ProjectCache,
): void {
	const validated = ts.createProgram(
		[...roots, ...outputs.keys()],
		{ ...parsed.options, noEmit: true },
		createOutputHost(ts, parsed.options, outputs, cache),
		cache?.validation,
	);
	if (cache) cache.validation = validated;
	// Only the mapper files are checked: the rest of the project answers to its own compiler,
	// whose version and defaults may differ from this one's.
	const diagnostics = [
		...validated.getOptionsDiagnostics(),
		...validated.getGlobalDiagnostics(),
		...[...outputs.keys()].flatMap((file) => {
			const source = validated.getSourceFile(file);
			return source
				? [
						...validated.getSyntacticDiagnostics(source),
						...validated.getSemanticDiagnostics(source),
					]
				: [];
		}),
	];
	if (diagnostics.length) throw new Error(formatDiagnostics(ts, diagnostics));
}

/**
 * Write the compiled mapper modules where the project's own compiler puts them, after it
 * has run. The whole project is the program, so the output layout is the one tsc computes.
 */
export function emitOutputs(
	ts: typeof TypeScript,
	project: string,
	parsed: TypeScript.ParsedCommandLine,
	outputs: ReadonlyMap<string, GeneratedMapper>,
): string[] {
	if (parsed.options.noEmit) {
		throw new Error(
			`${project} has noEmit; point --project at the tsconfig your build emits with.`,
		);
	}
	const code = new Map([...outputs].map(([file, output]) => [file, output.code]));
	const program = ts.createProgram(
		parsed.fileNames,
		parsed.options,
		createOutputHost(ts, parsed.options, code, undefined),
	);
	const written: string[] = [];
	for (const [file, output] of outputs) {
		const source = program.getSourceFile(file);
		if (!source) throw new Error(`${file} is not part of ${project}.`);
		const result = program.emit(source, (name, text) => {
			ts.sys.writeFile(name, finishEmitted(name, text, output.map));
			written.push(name);
		});
		if (result.emitSkipped) throw new Error(`Nothing was emitted for ${file}.`);
	}
	return written;
}

/** Point emitted source maps at the handwritten file rather than at the generated code. */
function finishEmitted(name: string, text: string, map: SourceMap): string {
	if (name.endsWith('.map')) return chainSourceMap(text, map).toString();
	const inline = text.match(INLINE_SOURCE_MAP);
	if (!inline) return text;
	const chained = chainSourceMap(Buffer.from(inline[1]!, 'base64').toString(), map);
	return text.replace(INLINE_SOURCE_MAP, inlineSourceMap(chained));
}
