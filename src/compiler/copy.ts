import type TypeScript from '@typescript/typescript6';

import type { Collection, TypeTools } from './types.js';
import type { Expr } from './model.js';

export interface CopyPlanner {
	/** Copy a whole collection or tuple when its values can be copied; nested ones recurse. */
	copyCollection(
		from: TypeScript.Type,
		to: TypeScript.Type,
		expression: Expr,
		depth: number,
	): Expr | undefined;
	/** Map each value of a collection with a method; with `bridge`, empty values skip the call. */
	mapElements(
		callee: string,
		expression: Expr,
		from: Collection,
		to: Collection,
		bridge: boolean,
	): Expr | undefined;
	/** Both sides hold values the same way, and a Map's or record's keys carry over. */
	sameShape(from: Collection, to: Collection): boolean;
}

export function createCopyPlanner(checker: TypeScript.TypeChecker, types: TypeTools): CopyPlanner {
	function sameShape(from: Collection, to: Collection): boolean {
		if (from.kind !== to.kind) return false;
		if (!from.key || !to.key) return true;
		return types.canCopyDirectly(from.key) && checker.isTypeAssignableTo(from.key, to.key);
	}

	function copyValue(
		from: TypeScript.Type,
		to: TypeScript.Type,
		value: Expr,
		depth: number,
	): Expr | undefined {
		const nested = copyCollection(from, to, value, depth);
		if (nested) return nested;
		if (
			!(types.canCopyDirectly(from) && types.canCopyDirectly(to)) &&
			!types.isSameObject(from, to)
		)
			return undefined;
		if (
			!checker.isTypeAssignableTo(checker.getNonNullableType(from), checker.getNonNullableType(to))
		)
			return undefined;
		if (checker.isTypeAssignableTo(from, to)) return value;
		const empty = types.emptyElement(to);
		return empty
			? { kind: 'coalesce', argument: value, fallback: { kind: 'literal', text: empty } }
			: undefined;
	}

	function copyTuple(
		from: TypeScript.Type,
		to: TypeScript.Type,
		expression: Expr,
		depth: number,
	): Expr | undefined {
		const fromElements = types.tupleElementsOf(from);
		const toElements = types.tupleElementsOf(to);
		if (!fromElements || !toElements || fromElements.length !== toElements.length) return undefined;
		const elements: Expr[] = [];
		for (const [index, fromElement] of fromElements.entries()) {
			const element = copyValue(
				fromElement,
				toElements[index]!,
				{ kind: 'index', from: expression, index },
				depth,
			);
			if (!element) return undefined;
			elements.push(element);
		}
		return { kind: 'tuple', elements };
	}

	function copyCollection(
		from: TypeScript.Type,
		to: TypeScript.Type,
		expression: Expr,
		depth: number,
	): Expr | undefined {
		const fromCollection = types.collectionOf(from);
		const toCollection = types.collectionOf(to);
		if (!fromCollection || !toCollection) return copyTuple(from, to, expression, depth);
		if (!sameShape(fromCollection, toCollection)) return undefined;
		const { element: fromElement } = fromCollection;
		const { element: toElement } = toCollection;
		if (types.isUnsupportedType(fromElement) || types.isUnsupportedType(toElement))
			return undefined;

		if (
			(types.canCopyDirectly(fromElement) || types.isSameObject(fromElement, toElement)) &&
			checker.isTypeAssignableTo(fromElement, toElement)
		)
			return { kind: 'copy', of: toCollection.kind, argument: expression };

		const item = `__mappergenItem${depth}`;
		const element = copyValue(fromElement, toElement, { kind: 'item', name: item }, depth + 1);
		return element
			? { kind: 'map', of: toCollection.kind, argument: expression, item, body: element }
			: undefined;
	}

	function mapElements(
		callee: string,
		expression: Expr,
		from: Collection,
		to: Collection,
		bridge: boolean,
	): Expr | undefined {
		const item = '__mappergenItem0';
		const call: Expr = { kind: 'call', callee, arguments: [{ kind: 'item', name: item }] };
		if (!bridge || !types.isEmpty(from.element))
			return { kind: 'map', of: to.kind, argument: expression, item, body: call };
		const empty = types.emptyElement(to.element);
		return empty
			? {
					kind: 'map',
					of: to.kind,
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

	return { copyCollection, mapElements, sameShape };
}
