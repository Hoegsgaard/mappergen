import type { ImportBinding, ImportPlan } from './model.js';

/** The value imports generated code adds to each file, so that erased or absent imports are no concern. */
export interface ImportRegistry {
	/** Add an import to a file once; returns the alias generated code uses. */
	add(fileName: string, alias: string, specifier: string, binding: ImportBinding): string;
	forFile(fileName: string): ImportPlan[];
}

export function createImportRegistry(): ImportRegistry {
	const files = new Map<string, Map<string, ImportPlan>>();
	return {
		add(fileName, alias, specifier, binding) {
			let imports = files.get(fileName);
			if (!imports) {
				imports = new Map();
				files.set(fileName, imports);
			}
			if (!imports.has(alias)) imports.set(alias, { alias, specifier, binding });
			return alias;
		},
		forFile(fileName) {
			return [...(files.get(fileName)?.values() ?? [])];
		},
	};
}
