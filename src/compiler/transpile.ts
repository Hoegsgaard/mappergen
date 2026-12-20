import remapping, { type SourceMapInput } from '@jridgewell/remapping';
import type TypeScript from '@typescript/typescript6';
import type { SourceMap } from 'magic-string';

import type { GeneratedMapper } from './model.js';

export const INLINE_SOURCE_MAP =
	/\/\/# sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)\s*$/;

/** A map from compiled JavaScript to the generated TypeScript, continued back to the handwritten file. */
export function chainSourceMap(compiled: string, generated: SourceMap) {
	return remapping(compiled, (_file, context) =>
		// The loader sees the compiled map's sources at depth 1; the generated code's own sources end the chain.
		context.depth === 1 ? (generated as unknown as SourceMapInput) : null,
	);
}

export function inlineSourceMap(map: { toString(): string }): string {
	return `//# sourceMappingURL=data:application/json;base64,${Buffer.from(map.toString()).toString('base64')}`;
}

/** Compile one generated mapper module to JavaScript for the format Node has chosen for it. */
export function transpileGenerated(
	ts: typeof TypeScript,
	fileName: string,
	generated: GeneratedMapper,
	options: TypeScript.CompilerOptions,
	format: 'commonjs' | 'module',
): string {
	const commonjs = format === 'commonjs';
	const {
		moduleResolution: _resolution,
		outDir: _outDir,
		rootDir: _rootDir,
		verbatimModuleSyntax,
		...rest
	} = options;
	const compilerOptions: TypeScript.CompilerOptions = {
		...rest,
		module: commonjs ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
		rewriteRelativeImportExtensions: false,
		inlineSourceMap: true,
		inlineSources: true,
		sourceMap: false,
		declaration: false,
		declarationMap: false,
		noEmit: false,
		emitDeclarationOnly: false,
		composite: false,
		incremental: false,
	};
	if (!commonjs && verbatimModuleSyntax !== undefined)
		compilerOptions.verbatimModuleSyntax = verbatimModuleSyntax;
	const { outputText } = ts.transpileModule(generated.code, {
		fileName,
		reportDiagnostics: false,
		compilerOptions,
	});
	const inline = outputText.match(INLINE_SOURCE_MAP);
	if (!inline) return outputText;
	const chained = chainSourceMap(Buffer.from(inline[1]!, 'base64').toString(), generated.map);
	return outputText.replace(INLINE_SOURCE_MAP, inlineSourceMap(chained));
}
