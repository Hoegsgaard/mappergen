import type TypeScript from '@typescript/typescript6';

import type { Empty } from './model.js';

export interface TypeTools {
	getSymbolType(symbol: TypeScript.Symbol | undefined): TypeScript.Type;
	isUnsupportedType(type: TypeScript.Type): boolean;
	/** `any` or `unknown`: a value that says nothing about itself. */
	isOpaque(type: TypeScript.Type): boolean;
	canCopyDirectly(type: TypeScript.Type): boolean;
	hasFlag(type: TypeScript.Type, flag: TypeScript.TypeFlags): boolean;
	isEmpty(type: TypeScript.Type): boolean;
	elementTypeOf(type: TypeScript.Type): TypeScript.Type | undefined;
	emptyElement(element: TypeScript.Type): Empty | undefined;
}

export function createTypeTools(ts: typeof TypeScript, checker: TypeScript.TypeChecker): TypeTools {
	const isOpaque = (type: TypeScript.Type): boolean =>
		Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));

	const isUnsupportedType = (type: TypeScript.Type): boolean =>
		Boolean(
			type.flags &
			(ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never | ts.TypeFlags.TypeParameter),
		);

	const canCopyDirectly = (type: TypeScript.Type): boolean => {
		if (type.isUnion()) return type.types.every(canCopyDirectly);
		if (isUnsupportedType(type)) return false;
		if (
			type.flags &
			(ts.TypeFlags.StringLike |
				ts.TypeFlags.NumberLike |
				ts.TypeFlags.BooleanLike |
				ts.TypeFlags.BigIntLike |
				ts.TypeFlags.Null |
				ts.TypeFlags.Undefined |
				ts.TypeFlags.EnumLike)
		)
			return true;
		// Only the built-in Date, not an unrelated class named Date.
		return (
			type.symbol?.name === 'Date' &&
			(type.symbol.declarations?.some((d) =>
				/[/\\]lib\.[^/\\]+\.d\.ts$/.test(d.getSourceFile().fileName),
			) ??
				false)
		);
	};

	const hasFlag = (type: TypeScript.Type, flag: TypeScript.TypeFlags): boolean =>
		type.isUnion() ? type.types.some((t) => hasFlag(t, flag)) : Boolean(type.flags & flag);

	return {
		getSymbolType(symbol) {
			if (!symbol) throw new Error('Unable to resolve a symbol for mapping.');
			// A property of a mapped type, such as a Prisma payload, has no declaration of its own.
			const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
			return declaration
				? checker.getTypeOfSymbolAtLocation(symbol, declaration)
				: checker.getTypeOfSymbol(symbol);
		},
		isUnsupportedType,
		isOpaque,
		canCopyDirectly,
		hasFlag,
		isEmpty: (type) => hasFlag(type, ts.TypeFlags.Null) || hasFlag(type, ts.TypeFlags.Undefined),
		// isArrayType covers ReadonlyArray, not tuples.
		elementTypeOf: (type) =>
			checker.isArrayType(type)
				? checker.getTypeArguments(type as TypeScript.TypeReference)[0]
				: undefined,
		emptyElement: (element) =>
			hasFlag(element, ts.TypeFlags.Undefined)
				? 'undefined'
				: hasFlag(element, ts.TypeFlags.Null)
					? 'null'
					: undefined,
	};
}
