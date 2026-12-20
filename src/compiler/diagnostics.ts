import type TypeScript from '@typescript/typescript6';

/** One mapping error, placed in its file. */
export interface DiagnosticEntry {
	fileName: string;
	start: number;
	length: number;
	message: string;
	/** `file:line:column: message`, as the build prints it. */
	text: string;
}

export interface Diagnostics {
	/** Report an error at a node and abort the current unit of work. */
	fail(node: TypeScript.Node, message: string): never;
	/** Run one unit of work; a failure is recorded and the unit yields nothing. */
	collect<T>(work: () => T): T | undefined;
	readonly entries: readonly DiagnosticEntry[];
	readonly messages: readonly string[];
}

class MappingError extends Error {
	constructor(readonly entry: DiagnosticEntry) {
		super(entry.text);
	}
}

export function createDiagnostics(): Diagnostics {
	const entries: DiagnosticEntry[] = [];
	return {
		fail(node, message) {
			const file = node.getSourceFile();
			const start = node.getStart();
			const pos = file.getLineAndCharacterOfPosition(start);
			// A JSDoc tag runs on to the next line's asterisk; the error covers the rule itself.
			const length = file.text.slice(start, node.end).replace(/[\s*]+$/, '').length;
			throw new MappingError({
				fileName: file.fileName,
				start,
				length,
				message,
				text: `${file.fileName}:${pos.line + 1}:${pos.character + 1}: ${message}`,
			});
		},
		collect(work) {
			try {
				return work();
			} catch (error) {
				if (error instanceof MappingError) entries.push(error.entry);
				else {
					const text = error instanceof Error ? error.message : String(error);
					entries.push({ fileName: '', start: 0, length: 0, message: text, text });
				}
				return undefined;
			}
		},
		entries,
		get messages() {
			return entries.map((entry) => entry.text);
		},
	};
}
