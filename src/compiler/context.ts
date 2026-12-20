import type TypeScript from '@typescript/typescript6';

import type { Diagnostics } from './diagnostics.js';
import type { ImportRegistry } from './imports.js';
import type { TypeTools } from './types.js';

/** What every analysis step needs: the compiler, the program's checker and where to report. */
export interface AnalysisContext {
	ts: typeof TypeScript;
	checker: TypeScript.TypeChecker;
	options: TypeScript.CompilerOptions;
	roots: readonly string[];
	diagnostics: Diagnostics;
	types: TypeTools;
	imports: ImportRegistry;
}
