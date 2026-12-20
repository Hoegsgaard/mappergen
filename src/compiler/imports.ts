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
			// The same import is added once; a different one behind the same alias gets a number.
			for (let n = 0; ; n++) {
				const name = n ? `${alias}${n}` : alias;
				const existing = imports.get(name);
				if (!existing) {
					imports.set(name, { alias: name, specifier, binding });
					return name;
				}
				if (
					existing.specifier === specifier &&
					existing.binding.kind === binding.kind &&
					(binding.kind !== 'named' ||
						existing.binding.kind !== 'named' ||
						existing.binding.exported === binding.exported)
				)
					return name;
			}
		},
		forFile(fileName) {
			return [...(files.get(fileName)?.values() ?? [])];
		},
	};
}
