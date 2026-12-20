import type TypeScript from '@typescript/typescript6';

export function hasModifier(
	ts: typeof TypeScript,
	node: TypeScript.Node,
	kind: TypeScript.ModifierSyntaxKind,
): boolean {
	return (
		ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false)
	);
}

export function jsDocTags(
	ts: typeof TypeScript,
	node: TypeScript.Node,
): readonly TypeScript.JSDocTag[] {
	return ts.getJSDocTags(node);
}

export function tagText(tag: TypeScript.JSDocTag): string {
	return typeof tag.comment === 'string' ? tag.comment.trim() : '';
}

export function isMapper(ts: typeof TypeScript, node: TypeScript.Node): boolean {
	return jsDocTags(ts, node).some((t) => t.tagName.text === 'mapper');
}

/** A type-only import is erased, so its name cannot be used at runtime. */
export function isTypeOnlyImport(
	ts: typeof TypeScript,
	symbol: TypeScript.Symbol | undefined,
): boolean {
	return (symbol?.declarations ?? []).some((imported) => {
		let node: TypeScript.Node | undefined = imported;
		while (node && !ts.isSourceFile(node)) {
			if (
				(ts.isImportClause(node) ||
					ts.isImportSpecifier(node) ||
					ts.isImportEqualsDeclaration(node)) &&
				node.isTypeOnly
			)
				return true;
			node = node.parent;
		}
		return false;
	});
}

/** A known word within a small edit distance of `name`, for "did you mean" errors. */
export function suggest(name: string, known: readonly string[]): string | undefined {
	const lower = name.toLowerCase();
	return known.find((word) => word !== name && distance(lower, word) <= (word.length >= 6 ? 2 : 1));
}

function distance(a: string, b: string): number {
	let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
			current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
		}
		previous = current;
	}
	return previous[b.length] ?? 0;
}
