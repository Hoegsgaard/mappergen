import type TypeScript from '@typescript/typescript6';

import type { Expr } from './model.js';
import type { TypeTools } from './types.js';

export interface CopyPlanner {
	/** Copy a whole array when its elements can be copied; nested arrays recurse. */
	copyArray(
		from: TypeScript.Type,
		to: TypeScript.Type,
		expression: Expr,
		depth: number,
	): Expr | undefined;
	/** Map each element of an array with a method; with `bridge`, empty elements skip the call. */
	mapElements(
		callee: string,
		expression: Expr,
		from: TypeScript.Type,
		to: TypeScript.Type,
		bridge: boolean,
	): Expr | undefined;
}

export function createCopyPlanner(checker: TypeScript.TypeChecker, types: TypeTools): CopyPlanner {
	function copyElement(
		from: TypeScript.Type,
		to: TypeScript.Type,
		value: Expr,
		depth: number,
	): Expr | undefined {
		const nested = copyArray(from, to, value, depth);
		if (nested) return nested;
		if (!types.canCopyDirectly(from) || !types.canCopyDirectly(to)) return undefined;
		if (
			!checker.isTypeAssignableTo(checker.getNonNullableType(from), checker.getNonNullableType(to))
		)
			return undefined;
		if (checker.isTypeAssignableTo(from, to)) return value;
		const empty = types.emptyElement(to);
		return empty ? { kind: 'coalesce', argument: value, fallback: empty } : undefined;
	}

	function copyArray(
		from: TypeScript.Type,
		to: TypeScript.Type,
		expression: Expr,
		depth: number,
	): Expr | undefined {
		const fromElement = types.elementTypeOf(from);
		const toElement = types.elementTypeOf(to);
		if (!fromElement || !toElement) return undefined;
		if (types.isUnsupportedType(fromElement) || types.isUnsupportedType(toElement))
			return undefined;

		if (types.canCopyDirectly(fromElement) && checker.isTypeAssignableTo(fromElement, toElement))
			return { kind: 'spread', argument: expression };

		const item = `__mappergenItem${depth}`;
		const element = copyElement(fromElement, toElement, { kind: 'item', name: item }, depth + 1);
		return element ? { kind: 'map', argument: expression, item, body: element } : undefined;
	}

	function mapElements(
		callee: string,
		expression: Expr,
		from: TypeScript.Type,
		to: TypeScript.Type,
		bridge: boolean,
	): Expr | undefined {
		const item = '__mappergenItem0';
		const call: Expr = { kind: 'call', callee, argument: { kind: 'item', name: item } };
		if (!bridge || !types.isEmpty(from))
			return { kind: 'map', argument: expression, item, body: call };
		const empty = types.emptyElement(to);
		return empty
			? {
					kind: 'map',
					argument: expression,
					item,
					body: {
						kind: 'ifAbsent',
						test: { kind: 'item', name: item },
						then: { kind: 'literal', text: empty },
						otherwise: call,
					},
				}
			: undefined;
	}

	return { copyArray, mapElements };
}
