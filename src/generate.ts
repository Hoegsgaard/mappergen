import { resolve } from 'node:path';

import type TypeScript from '@typescript/typescript6';

import { analyze } from './compiler/analyze.js';
import { createDiagnostics } from './compiler/diagnostics.js';
import { emitFile } from './compiler/emit.js';
import type { GeneratedMapper } from './compiler/model.js';
import { assertCompilerVersion, loadProject, typecheckOutputs } from './compiler/program.js';

export type { GeneratedMapper } from './compiler/model.js';

export interface GenerateOptions {
	onDependencies?: (files: readonly string[]) => void;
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

/** Analyze and typecheck mapping implementations with maps back to handwritten contracts. */
export function generateWithMaps(
	ts: typeof TypeScript,
	project: string,
	{ onDependencies }: GenerateOptions = {},
): Map<string, GeneratedMapper> {
	assertCompilerVersion(ts);
	const { parsed, program, roots } = loadProject(ts, project);
	onDependencies?.(program.getSourceFiles().map((file) => file.fileName));

	const diagnostics = createDiagnostics();
	const plans = analyze(ts, program, roots, diagnostics);
	if (diagnostics.messages.length) throw new Error(diagnostics.messages.join('\n'));

	const mapped = new Map<string, GeneratedMapper>();
	for (const plan of plans) mapped.set(resolve(plan.fileName), emitFile(plan));
	if (!mapped.size) throw new Error('No @mapper contracts found in the project.');

	typecheckOutputs(
		ts,
		parsed,
		roots,
		new Map([...mapped].map(([file, output]) => [file, output.code])),
	);
	return mapped;
}
