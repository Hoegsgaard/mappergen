import { resolve } from 'node:path';

import type TypeScript from '@typescript/typescript6';

import { analyze } from './compiler/analyze.js';
import { createDiagnostics } from './compiler/diagnostics.js';
import { emitFile } from './compiler/emit.js';
import type { GeneratedMapper } from './compiler/model.js';
import {
	assertCompilerVersion,
	createProjectCache,
	emitOutputs,
	loadProject,
	typecheckOutputs,
} from './compiler/program.js';

export type { GeneratedMapper } from './compiler/model.js';

export interface GenerateOptions {
	onDependencies?: (files: readonly string[]) => void;
}

/** Generates a project's mappers again and again, reusing what has not changed in between. */
export interface Generator {
	/** Analyze, generate and typecheck; throws with every mapping error in the project. */
	generate(): Map<string, GeneratedMapper>;
	/** Every file the last generation read, mapper files and their imports alike. */
	readonly dependencies: ReadonlySet<string>;
	/** The project's compiler options, after the first generation. */
	readonly options: TypeScript.CompilerOptions;
	/** Write the last generation's modules where the project's compiler emits, after it has run. */
	emit(): string[];
}

export function createGenerator(ts: typeof TypeScript, project: string): Generator {
	assertCompilerVersion(ts);
	const configPath = resolve(project);
	const cache = createProjectCache();
	let dependencies = new Set<string>();
	let parsed: TypeScript.ParsedCommandLine | undefined;
	let last: Map<string, GeneratedMapper> | undefined;

	return {
		generate() {
			const loaded = loadProject(ts, configPath, cache);
			parsed = loaded.parsed;
			dependencies = new Set(loaded.program.getSourceFiles().map((file) => file.fileName));

			const diagnostics = createDiagnostics();
			const plans = analyze(ts, loaded.program, loaded.roots, diagnostics);
			if (diagnostics.messages.length) throw new Error(diagnostics.messages.join('\n'));

			const mapped = new Map<string, GeneratedMapper>();
			for (const plan of plans) mapped.set(resolve(plan.fileName), emitFile(plan));
			if (!mapped.size) throw new Error('No @mapper classes found in the project.');

			typecheckOutputs(
				ts,
				parsed,
				[...loaded.roots, ...loaded.declarations],
				new Map([...mapped].map(([file, output]) => [file, output.code])),
				cache,
			);
			last = mapped;
			return mapped;
		},
		get dependencies() {
			return dependencies;
		},
		get options() {
			return parsed?.options ?? {};
		},
		emit() {
			if (!parsed || !last) throw new Error('Generate before emitting.');
			return emitOutputs(ts, configPath, parsed, last);
		},
	};
}

/** Generate mapper implementations without source maps. */
export function generate(
	ts: typeof TypeScript,
	project: string,
	options: GenerateOptions = {},
): Map<string, string> {
	return new Map(
		[...generateWithMaps(ts, project, options)].map(([file, output]) => [file, output.code]),
	);
}

/** Analyze and typecheck mapping implementations with maps back to the handwritten mappers. */
export function generateWithMaps(
	ts: typeof TypeScript,
	project: string,
	{ onDependencies }: GenerateOptions = {},
): Map<string, GeneratedMapper> {
	const generator = createGenerator(ts, project);
	const mapped = generator.generate();
	onDependencies?.([...generator.dependencies]);
	return mapped;
}
