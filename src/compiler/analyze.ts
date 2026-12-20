import type TypeScript from '@typescript/typescript6';

import { parseFieldRule } from './annotations.js';
import type { AnalysisContext } from './context.js';
import { createCopyPlanner } from './copy.js';
import { createDelegateResolver } from './delegates.js';
import type { Diagnostics } from './diagnostics.js';
import type {
	Empty,
	Expr,
	FieldPlan,
	FieldRule,
	FilePlan,
	Guard,
	MapperPlan,
	MethodPlan,
} from './model.js';
import { hasModifier, isMapper, jsDocTags, tagText } from './syntax.js';
import { createTargetAnalysis } from './targets.js';
import { createTypeTools } from './types.js';

const RULE_TAGS = new Set(['map', 'convert', 'delegate']);
type RuleTag = 'map' | 'convert' | 'delegate';

/** Resolve every @mapper contract in the project into a plan, reporting all errors found. */
export function analyze(
	ts: typeof TypeScript,
	program: TypeScript.Program,
	roots: readonly string[],
	diagnostics: Diagnostics,
): FilePlan[] {
	const checker = program.getTypeChecker();
	const types = createTypeTools(ts, checker);
	const ctx: AnalysisContext = { ts, checker, roots, diagnostics, types };
	const copy = createCopyPlanner(checker, types);
	const targets = createTargetAnalysis(ctx);
	const mappedFiles = program
		.getSourceFiles()
		.filter((file) => roots.includes(file.fileName) && !file.isDeclarationFile);
	const delegates = createDelegateResolver(ctx, mappedFiles);

	function fail(node: TypeScript.Node, message: string): never {
		return diagnostics.fail(node, message);
	}

	function ruleTags(method: TypeScript.MethodDeclaration): [RuleTag, TypeScript.JSDocTag][] {
		return jsDocTags(ts, method).flatMap((tag) => {
			const name = tag.tagName.text;
			return RULE_TAGS.has(name) ? [[name as RuleTag, tag]] : [];
		});
	}

	function parseRule(
		tagName: RuleTag,
		tag: TypeScript.JSDocTag,
	): ReturnType<typeof parseFieldRule> {
		try {
			return parseFieldRule(tagName, tagText(tag));
		} catch (error) {
			fail(tag, error instanceof Error ? error.message : String(error));
		}
	}

	function collectRules(
		method: TypeScript.MethodDeclaration,
		properties: readonly TypeScript.Symbol[],
	): Map<string, FieldRule> {
		const rules = new Map<string, FieldRule>();
		for (const [tagName, tag] of ruleTags(method)) {
			const { key, value } = parseRule(tagName, tag);
			if (key === undefined)
				fail(
					tag,
					'Expected @delegate targetField mappingMethod; a single argument names the element mapping method of a list mapping method.',
				);
			if (!properties.some((p) => p.name === key)) fail(tag, `Unknown target field '${key}'.`);

			const rule = rules.get(key) ?? {};
			if (rule[tagName]) fail(tag, `Duplicate @${tagName} for '${key}'.`);
			rule[tagName] = value;
			if (rule.convert && rule.delegate)
				fail(tag, `Field '${key}' cannot have both @convert and @delegate.`);
			rules.set(key, rule);
		}
		return rules;
	}

	function planList(
		method: TypeScript.MethodDeclaration,
		source: TypeScript.Type,
		target: TypeScript.Type,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): Expr {
		const from = types.elementTypeOf(source);
		const to = types.elementTypeOf(target);
		if (!from || !to) {
			fail(
				method,
				`A list mapping method must have an array source and an array target; received ${checker.typeToString(source)} and ${checker.typeToString(target)}.`,
			);
		}
		if (types.isUnsupportedType(from) || types.isUnsupportedType(to)) {
			fail(method, 'List elements have an unsupported type.');
		}

		let delegate: string | undefined;
		for (const [tagName, tag] of ruleTags(method)) {
			if (tagName !== 'delegate') {
				fail(
					tag,
					`@${tagName} is not supported on a list mapping method: it maps elements, not fields.`,
				);
			}
			const parsedRule = parseRule(tagName, tag);
			if (parsedRule.key !== undefined) {
				fail(
					tag,
					'@delegate on a list mapping method names only the element mapping method, as @delegate mappingMethod.',
				);
			}
			if (delegate) fail(tag, 'Duplicate @delegate for the elements.');
			delegate = parsedRule.value;
		}

		if (!delegate) {
			const copied = copy.copyArray(source, target, { kind: 'source' }, 0);
			if (!copied) {
				fail(
					method,
					'Elements need an explicit rule: add @delegate to map them with another mapping method.',
				);
			}
			return copied;
		}

		const { callee, signature } = delegates.resolveDelegate(delegate, method, mapperClass, file);
		const parameterType =
			signature.parameters.length === 1 ? types.getSymbolType(signature.parameters[0]) : undefined;
		if (
			parameterType === undefined ||
			!checker.isTypeAssignableTo(checker.getNonNullableType(from), parameterType)
		) {
			fail(
				method,
				`Delegate '${delegate}' cannot accept elements of type ${checker.typeToString(from)}.`,
			);
		}

		const delegated = checker.getReturnTypeOfSignature(signature);
		if (
			types.isUnsupportedType(delegated) ||
			!checker.isTypeAssignableTo(delegated, checker.getNonNullableType(to))
		) {
			fail(
				method,
				`Delegate '${delegate}' cannot produce elements of target ${checker.typeToString(target)}.`,
			);
		}

		const mapped = copy.delegateElements(callee, { kind: 'source' }, from, to);
		if (!mapped) {
			fail(
				method,
				`Elements of type ${checker.typeToString(from)} allow null or undefined, but the target elements (${checker.typeToString(to)}) do not.`,
			);
		}
		return mapped;
	}

	function planField(
		property: TypeScript.Symbol,
		rule: FieldRule,
		sourceProperties: ReadonlyMap<string, TypeScript.Symbol>,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): FieldPlan {
		const targetType = types.getSymbolType(property);
		if (types.isUnsupportedType(targetType))
			fail(method, `Target '${property.name}' has an unsupported type.`);

		const sourceName = rule.map ?? property.name;
		const sourceProperty = sourceProperties.get(sourceName);
		if (!sourceProperty)
			fail(
				method,
				`Unmapped target '${property.name}': source field '${sourceName}' is missing (optional fields also require an explicit source).`,
			);

		const sourceType = types.getSymbolType(sourceProperty);
		if (types.isUnsupportedType(sourceType))
			fail(method, `Source '${sourceName}' has an unsupported type.`);

		// Captured before expression is rewritten, so a guard never wraps a conversion.
		const access: Expr = { kind: 'access', field: sourceName };
		const sourceOptional = Boolean(sourceProperty.flags & ts.SymbolFlags.Optional);
		const targetOptional = Boolean(property.flags & ts.SymbolFlags.Optional);
		// Reading an optional property yields `T | undefined`, even under
		// exactOptionalPropertyTypes, where the symbol type drops that member.
		const readType = sourceOptional
			? checker.getNullableType(sourceType, ts.TypeFlags.Undefined)
			: sourceType;
		const targetNull = types.hasFlag(targetType, ts.TypeFlags.Null);
		const targetUndefined = types.hasFlag(targetType, ts.TypeFlags.Undefined);
		const describe = (type: TypeScript.Type): string => checker.typeToString(type);
		let expression: Expr = access;
		// When set, the field is emitted conditionally rather than assigned.
		let guard: Guard | undefined;

		// Optional targets are omitted rather than assigned, so the result does not
		// depend on exactOptionalPropertyTypes; a required key cannot be omitted.
		const lift = (present: Guard, build: (empty: Empty) => Expr, reason: string): void => {
			if (targetOptional) guard = present;
			else if (targetUndefined) expression = build('undefined');
			else if (targetNull) expression = build('null');
			else
				fail(
					method,
					`Field '${property.name}': ${reason}; make the target optional or allow null or undefined, or add @convert.`,
				);
		};
		const whenPresent =
			(call: Expr) =>
			(empty: Empty): Expr => ({
				kind: 'ifPresent',
				test: access,
				then: call,
				otherwise: { kind: 'literal', text: empty },
			});

		if (rule.delegate) {
			const { callee, signature } = delegates.resolveDelegate(
				rule.delegate,
				method,
				mapperClass,
				file,
			);
			const parameterType =
				signature.parameters.length === 1
					? types.getSymbolType(signature.parameters[0])
					: undefined;
			const accepts = (value: TypeScript.Type): boolean =>
				parameterType !== undefined && checker.isTypeAssignableTo(value, parameterType);

			// A generated mapping method cannot declare a nullable parameter, so
			// the call site drops the empty case instead of passing it on.
			const input = checker.getNonNullableType(readType);
			const fromElement = types.elementTypeOf(input);
			const toElement = types.elementTypeOf(checker.getNonNullableType(targetType));
			const delegated = checker.getReturnTypeOfSignature(signature);
			const produces = (expected: TypeScript.Type, what: string): void => {
				if (types.isUnsupportedType(delegated) || !checker.isTypeAssignableTo(delegated, expected))
					fail(
						method,
						`Delegate '${rule.delegate}' cannot produce ${what} '${property.name}' (${describe(targetType)}).`,
					);
			};

			let call: Expr;
			if (accepts(input)) {
				produces(targetType, 'target');
				call = { kind: 'call', callee, argument: access };
			} else if (fromElement && toElement && accepts(checker.getNonNullableType(fromElement))) {
				produces(checker.getNonNullableType(toElement), 'elements of target');
				const mapped = copy.delegateElements(callee, access, fromElement, toElement);
				if (!mapped)
					fail(
						method,
						`Field '${property.name}': elements of '${sourceName}' allow null or undefined, but the target elements (${describe(toElement)}) do not.`,
					);
				call = mapped;
			} else {
				fail(
					method,
					fromElement
						? `Delegate '${rule.delegate}' cannot accept field '${sourceName}' (${describe(input)}) or its elements (${describe(fromElement)}).`
						: `Delegate '${rule.delegate}' cannot accept field '${sourceName}' (${describe(input)}).`,
				);
			}

			expression = call;
			if (types.isEmpty(readType))
				lift(
					{ kind: 'present', argument: access },
					whenPresent(call),
					`'${rule.delegate}' cannot receive ${describe(readType)}`,
				);
		} else if (rule.convert) {
			const converter = mapperClass.members.find(
				(m): m is TypeScript.MethodDeclaration =>
					ts.isMethodDeclaration(m) &&
					ts.isIdentifier(m.name) &&
					m.name.text === rule.convert &&
					!!m.body,
			);
			if (
				!converter ||
				hasModifier(ts, converter, ts.SyntaxKind.PrivateKeyword) ||
				hasModifier(ts, converter, ts.SyntaxKind.StaticKeyword) ||
				converter.typeParameters?.length
			) {
				const abstract = mapperClass.members.some(
					(m) =>
						ts.isMethodDeclaration(m) &&
						ts.isIdentifier(m.name) &&
						m.name.text === rule.convert &&
						hasModifier(ts, m, ts.SyntaxKind.AbstractKeyword),
				);
				fail(
					method,
					abstract
						? `Converter '${rule.convert}' is an abstract mapping method; use @delegate to generate the nested mapping.`
						: `Converter '${rule.convert}' must be a concrete public/protected instance method on the contract.`,
				);
			}

			const conversion = checker.getSignatureFromDeclaration(converter);
			if (!conversion) fail(converter, 'Unable to resolve converter signature.');
			// Handwritten converters stay exact: the field is passed as declared.
			if (
				conversion.parameters.length !== 1 ||
				!checker.isTypeAssignableTo(readType, types.getSymbolType(conversion.parameters[0]))
			) {
				fail(
					method,
					`Converter '${rule.convert}' cannot accept field '${sourceName}' (${describe(readType)}).`,
				);
			}

			const converted = checker.getReturnTypeOfSignature(conversion);
			if (types.isUnsupportedType(converted) || !checker.isTypeAssignableTo(converted, targetType))
				fail(
					method,
					`Converter '${rule.convert}' cannot produce target '${property.name}' (${describe(targetType)}).`,
				);

			expression = { kind: 'call', callee: `this.${rule.convert}`, argument: expression };
		} else {
			const copied = copy.copyArray(
				checker.getNonNullableType(readType),
				checker.getNonNullableType(targetType),
				access,
				0,
			);
			if (copied) {
				expression = copied;
				if (types.isEmpty(readType))
					lift(
						{ kind: 'present', argument: access },
						whenPresent(copied),
						`${describe(readType)} is not assignable to ${describe(targetType)}`,
					);
			} else {
				if (!types.canCopyDirectly(sourceType) || !types.canCopyDirectly(targetType))
					fail(
						method,
						`Field '${property.name}' needs an explicit rule: add @delegate to map it with another mapping method, or @convert for a handwritten conversion.`,
					);

				// Compare payloads; null/undefined differences are lifted below, not rejected.
				if (
					!checker.isTypeAssignableTo(
						checker.getNonNullableType(readType),
						checker.getNonNullableType(targetType),
					)
				)
					fail(
						method,
						`Field '${property.name}': ${describe(readType)} is not assignable to ${describe(targetType)}; add @convert.`,
					);

				// Absence alone is handled by the `in` guard; a declared `undefined` is not.
				const absenceOnly = sourceOptional && !types.hasFlag(sourceType, ts.TypeFlags.Undefined);
				const liftNull = types.hasFlag(readType, ts.TypeFlags.Null) && !targetNull;
				const liftUndefined =
					types.hasFlag(readType, ts.TypeFlags.Undefined) &&
					!targetUndefined &&
					!(targetOptional && absenceOnly);

				if (liftNull || liftUndefined)
					lift(
						{ kind: targetNull ? 'defined' : 'present', argument: access },
						(empty) => ({ kind: 'coalesce', argument: access, empty }),
						`${describe(readType)} is not assignable to ${describe(targetType)}`,
					);
				else if (targetOptional && sourceOptional) guard = { kind: 'has', field: sourceName };
			}
		}

		const plan: FieldPlan = { target: property.name, expression };
		if (guard) plan.guard = guard;
		return plan;
	}

	function planMethod(
		method: TypeScript.ClassElement,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): MethodPlan {
		if (
			!ts.isMethodDeclaration(method) ||
			!ts.isIdentifier(method.name) ||
			method.typeParameters?.length ||
			hasModifier(ts, method, ts.SyntaxKind.ProtectedKeyword) ||
			hasModifier(ts, method, ts.SyntaxKind.PrivateKeyword) ||
			method.parameters.length !== 1 ||
			!method.type ||
			!method.parameters[0]?.type ||
			method.parameters[0].questionToken ||
			method.parameters[0].dotDotDotToken ||
			method.parameters[0].initializer
		) {
			fail(
				method,
				'Mapping methods must be public, non-generic, with one required typed parameter and an explicit return type.',
			);
		}

		const parameter = method.parameters[0];
		if (!parameter?.type) fail(method, 'Mapping parameter must have an explicit type.');

		const signature = checker.getSignatureFromDeclaration(method);
		if (!signature) fail(method, 'Unable to resolve mapping signature.');

		const source = types.getSymbolType(signature.parameters[0]);
		const target = checker.getReturnTypeOfSignature(signature);

		const range = {
			declaration: `${method.name.text}(source: ${parameter.type.getText()}): ${method.type.getText()}`,
			start: method.getStart(),
			end: method.end,
		};

		if (checker.isArrayType(source) || checker.isArrayType(target)) {
			return {
				kind: 'list',
				...range,
				expression: planList(method, source, target, mapperClass, file),
			};
		}

		const sourceProperties = new Map(
			targets.getObjectProperties(source, method, 'Source').map((p) => [p.name, p]),
		);
		const constructor = targets.classConstructor(target, method);
		const properties = targets.targetFields(target, method, constructor !== undefined);
		if (!properties.length) fail(method, 'Empty targets are unsupported.');

		const rules = collectRules(method, properties);
		const fields: FieldPlan[] = [];
		for (const property of properties) {
			const field = diagnostics.collect(() =>
				planField(
					property,
					rules.get(property.name) ?? {},
					sourceProperties,
					method,
					mapperClass,
					file,
				),
			);
			if (field) fields.push(field);
		}

		const plan: MethodPlan = { kind: 'object', ...range, fields };
		if (constructor) plan.construct = constructor;
		return plan;
	}

	function planMapper(
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): MapperPlan {
		if (
			!mapperClass.name ||
			!hasModifier(ts, mapperClass, ts.SyntaxKind.ExportKeyword) ||
			!hasModifier(ts, mapperClass, ts.SyntaxKind.AbstractKeyword) ||
			hasModifier(ts, mapperClass, ts.SyntaxKind.DefaultKeyword) ||
			mapperClass.typeParameters?.length ||
			mapperClass.heritageClauses?.length
		) {
			fail(
				mapperClass,
				'@mapper requires a named exported abstract class without generics or inheritance.',
			);
		}
		if (
			mapperClass.members.some((m) => ts.isConstructorDeclaration(m) || ts.isPropertyDeclaration(m))
		) {
			fail(mapperClass, 'Mapper contracts cannot have constructors or instance fields.');
		}

		const methods: MethodPlan[] = [];
		let declared = 0;
		for (const member of mapperClass.members) {
			if (!hasModifier(ts, member, ts.SyntaxKind.AbstractKeyword)) continue;
			declared++;
			const method = diagnostics.collect(() => planMethod(member, mapperClass, file));
			if (method) methods.push(method);
		}
		if (!declared) fail(mapperClass, 'A mapper must declare at least one abstract mapping method.');

		return { name: mapperClass.name.text, end: mapperClass.end, methods };
	}

	const plans: FilePlan[] = [];
	for (const file of mappedFiles) {
		const mappers: MapperPlan[] = [];
		for (const statement of file.statements) {
			if (!ts.isClassDeclaration(statement) || !isMapper(ts, statement)) continue;
			const mapper = diagnostics.collect(() => planMapper(statement, file));
			if (mapper) mappers.push(mapper);
		}
		if (!mappers.length) continue;

		const needs = delegates.needsFor(file.fileName);
		plans.push({
			fileName: file.fileName,
			text: file.text,
			mappers,
			needsRuntime: needs.runtime,
			contracts: [...needs.contracts.values()],
		});
	}
	return plans;
}
