import type TypeScript from '@typescript/typescript6';

export interface Diagnostics {
	/** Report an error at a node and abort the current unit of work. */
	fail(node: TypeScript.Node, message: string): never;
	/** Run one unit of work; a failure is recorded and the unit yields nothing. */
	collect<T>(work: () => T): T | undefined;
	readonly messages: readonly string[];
}

export function createDiagnostics(): Diagnostics {
	const messages: string[] = [];
	return {
		fail(node, message) {
			const file = node.getSourceFile();
			const pos = file.getLineAndCharacterOfPosition(node.getStart());
			throw new Error(`${file.fileName}:${pos.line + 1}:${pos.character + 1}: ${message}`);
		},
		collect(work) {
			try {
				return work();
			} catch (error) {
				messages.push(error instanceof Error ? error.message : String(error));
				return undefined;
			}
		},
		messages,
	};
}
