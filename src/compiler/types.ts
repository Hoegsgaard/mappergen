import type TypeScript from '@typescript/typescript6';

import type { CollectionKind, Empty } from './model.js';

export interface Collection {
	kind: CollectionKind;
	element: TypeScript.Type;
	/** The key type of a Map or record. */
	key?: TypeScript.Type;
}

export interface TypeTools {
	getSymbolType(symbol: TypeScript.Symbol | undefined): TypeScript.Type;
	isUnsupportedType(type: TypeScript.Type): boolean;
	/** `any` or `unknown`: a value that says nothing about itself. */
	isOpaque(type: TypeScript.Type): boolean;
	canCopyDirectly(type: TypeScript.Type): boolean;
	/** The very same declared object type on both sides, so the value passes through as it is. */
	isSameObject(from: TypeScript.Type, to: TypeScript.Type): boolean;
	hasFlag(type: TypeScript.Type, flag: TypeScript.TypeFlags): boolean;
	isEmpty(type: TypeScript.Type): boolean;
	/** An array, Set, Map or string-keyed record, with what it holds. */
	collectionOf(type: TypeScript.Type): Collection | undefined;
	/** The positions of a fixed-length tuple. */
	tupleElementsOf(type: TypeScript.Type): TypeScript.Type[] | undefined;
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

	/** Declared by the TypeScript standard library, not by a class of the same name. */
	const isLibType = (type: TypeScript.Type, name: string): boolean =>
		type.symbol?.name === name &&
		(type.symbol.declarations?.some((d) =>
			/[/\\]lib\.[^/\\]+\.d\.ts$/.test(d.getSourceFile().fileName),
		) ??
			false);

	const typeArguments = (type: TypeScript.Type): readonly TypeScript.Type[] =>
		checker.getTypeArguments(type as TypeScript.TypeReference);

	const collectionOf = (type: TypeScript.Type): Collection | undefined => {
		if (checker.isArrayType(type)) {
			const [element] = typeArguments(type);
			return element && { kind: 'array', element };
		}
		if (isLibType(type, 'Set') || isLibType(type, 'ReadonlySet')) {
			const [element] = typeArguments(type);
			return element && { kind: 'set', element };
		}
		if (isLibType(type, 'Map') || isLibType(type, 'ReadonlyMap')) {
			const [key, element] = typeArguments(type);
			return key && element ? { kind: 'map', element, key } : undefined;
		}
		// A record is nothing but one index signature; a shape with named fields is an object.
		if (
			type.flags & ts.TypeFlags.Object &&
			!type.isUnion() &&
			!checker.getPropertiesOfType(type).length &&
			!checker.getSignaturesOfType(type, ts.SignatureKind.Call).length &&
			!checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length
		) {
			const [info, second] = checker.getIndexInfosOfType(type);
			if (info && !second && info.keyType.flags & (ts.TypeFlags.String | ts.TypeFlags.Number))
				return { kind: 'record', element: info.type, key: info.keyType };
		}
		return undefined;
	};

	const tupleElementsOf = (type: TypeScript.Type): TypeScript.Type[] | undefined => {
		if (!checker.isTupleType(type)) return undefined;
		const target = (type as TypeScript.TypeReference).target as TypeScript.TupleType;
		if (target.hasRestElement || target.fixedLength !== target.elementFlags.length)
			return undefined;
		return [...typeArguments(type)];
	};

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
		return isLibType(type, 'Date');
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
		isSameObject: (from, to) => {
			const bare = checker.getNonNullableType(from);
			return (
				bare === checker.getNonNullableType(to) &&
				Boolean(bare.flags & ts.TypeFlags.Object) &&
				!isUnsupportedType(bare) &&
				collectionOf(bare) === undefined
			);
		},
		hasFlag,
		isEmpty: (type) => hasFlag(type, ts.TypeFlags.Null) || hasFlag(type, ts.TypeFlags.Undefined),
		collectionOf,
		tupleElementsOf,
		emptyElement: (element) =>
			hasFlag(element, ts.TypeFlags.Undefined)
				? 'undefined'
				: hasFlag(element, ts.TypeFlags.Null)
					? 'null'
					: undefined,
	};
}
