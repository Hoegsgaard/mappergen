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
