import type TypeScript from '@typescript/typescript6';

import { parseRule } from './annotations.js';
import { createCallResolver, formatMethodRef, type ResolvedCall } from './calls.js';
import type { AnalysisContext } from './context.js';
import { createCopyPlanner } from './copy.js';
import type { Diagnostics } from './diagnostics.js';
import { createImportRegistry } from './imports.js';
import type {
	Empty,
	Expr,
	FieldPlan,
	FilePlan,
	Guard,
	MapperPlan,
	MethodPlan,
	MethodRef,
	Rule,
} from './model.js';
import { hasModifier, isMapper, jsDocTags, suggest, tagText } from './syntax.js';
import { createTargetAnalysis } from './targets.js';
import { createTypeTools } from './types.js';

const RULE_TAGS = ['map', 'ignore'] as const;
const REMOVED_TAGS = new Map<string, string>([
	['convert', '@convert was replaced by @map: write @map target = converter(source).'],
	[
		'delegate',
		'@delegate was replaced by @map: write @map target = mappingMethod(source), or @map . = mappingMethod(.) on a list mapping method.',
	],
]);

/** What one object mapping method maps from and to. */
interface ObjectScope {
	method: TypeScript.MethodDeclaration;
	mapperClass: TypeScript.ClassDeclaration;
	file: TypeScript.SourceFile;
	sourceType: TypeScript.Type;
	sourceProperties: ReadonlyMap<string, TypeScript.Symbol>;
	isClass: boolean;
}

/** Resolve every @mapper class in the project into a plan, reporting all errors found. */
export function analyze(
	ts: typeof TypeScript,
	program: TypeScript.Program,
	roots: readonly string[],
	diagnostics: Diagnostics,
): FilePlan[] {
	const checker = program.getTypeChecker();
	const types = createTypeTools(ts, checker);
	const imports = createImportRegistry();
	const ctx: AnalysisContext = { ts, checker, roots, diagnostics, types, imports };
	const copy = createCopyPlanner(checker, types);
	const targets = createTargetAnalysis(ctx);
	const mappedFiles = program
		.getSourceFiles()
		.filter((file) => roots.includes(file.fileName) && !file.isDeclarationFile);
	const calls = createCallResolver(ctx, mappedFiles);
	const describe = (type: TypeScript.Type): string => checker.typeToString(type);

	function fail(node: TypeScript.Node, message: string): never {
		return diagnostics.fail(node, message);
	}

	/** The rules on a mapping method, in order. Other tags are left alone unless they look like a rule. */
	function rulesOf(method: TypeScript.MethodDeclaration): [Rule, TypeScript.JSDocTag][] {
		const rules: [Rule, TypeScript.JSDocTag][] = [];
		for (const tag of jsDocTags(ts, method)) {
			const name = tag.tagName.text;
			if (name === 'map' || name === 'ignore') {
				try {
					rules.push([parseRule(name, tagText(tag)), tag]);
				} catch (error) {
					fail(tag, error instanceof Error ? error.message : String(error));
				}
				continue;
			}
			const removed = REMOVED_TAGS.get(name);
			if (removed) fail(tag, removed);
			if (name === 'inverse')
				fail(tag, '@inverse is reserved for inverse mappings and not supported yet.');
			const hint = suggest(name, RULE_TAGS);
			if (hint) fail(tag, `Unknown tag '@${name}'. Did you mean '@${hint}'?`);
		}
		return rules;
	}

	function collectRules(
		method: TypeScript.MethodDeclaration,
		properties: readonly TypeScript.Symbol[],
	): Map<string, Rule> {
		const rules = new Map<string, Rule>();
		for (const [rule, tag] of rulesOf(method)) {
			const [name, ...rest] = rule.target;
			if (name === undefined)
				fail(tag, "'.' names the whole result; on an object mapping method, name a target field.");
			if (rest.length)
				fail(tag, `Nested target paths such as '${rule.target.join('.')}' are not supported yet.`);
			if (!properties.some((p) => p.name === name)) fail(tag, `Unknown target field '${name}'.`);
			if (rules.has(name)) fail(tag, `Duplicate rule for '${name}'.`);
			rules.set(name, rule);
		}
		return rules;
	}

	/** The one rule a list mapping method may carry: `@map . = mappingMethod(.)`. */
	function elementRule(method: TypeScript.MethodDeclaration): MethodRef | undefined {
		let found: MethodRef | undefined;
		for (const [rule, tag] of rulesOf(method)) {
			if (rule.kind !== 'map' || rule.target.length || rule.source.length || !rule.via)
				fail(
					tag,
					'A list mapping method maps elements, not fields: write @map . = mappingMethod(.).',
				);
			if (found) fail(tag, 'Duplicate rule for the elements.');
			found = rule.via;
		}
		return found;
	}

	function parameterTypeOf(call: ResolvedCall): TypeScript.Type | undefined {
		return call.signature.parameters.length === 1
			? types.getSymbolType(call.signature.parameters[0])
			: undefined;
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
				`A list mapping method must have an array source and an array target; received ${describe(source)} and ${describe(target)}.`,
			);
		}
		if (types.isUnsupportedType(from) || types.isUnsupportedType(to)) {
			fail(method, 'List elements have an unsupported type.');
		}

		const ref = elementRule(method);
		if (!ref) {
			const copied = copy.copyArray(source, target, { kind: 'source' }, 0);
			if (!copied) {
				fail(
					method,
					'Elements need an explicit rule: add @map . = mappingMethod(.) to map each element with another mapping method.',
				);
			}
			return copied;
		}

		const label = formatMethodRef(ref);
		const call = calls.resolve(ref, method, mapperClass, file);
		const parameterType = parameterTypeOf(call);
		const accepts = (value: TypeScript.Type): boolean =>
			parameterType !== undefined && checker.isTypeAssignableTo(value, parameterType);
		const returned = checker.getReturnTypeOfSignature(call.signature);
		const produces = (expected: TypeScript.Type): boolean =>
			!types.isUnsupportedType(returned) && checker.isTypeAssignableTo(returned, expected);
		const what = call.generated ? 'Mapping method' : 'Converter';

		// The whole list fits the method: call it once. A converter gets nothing else.
		if (accepts(source) || !call.generated) {
			if (!accepts(source))
				fail(method, `${what} '${label}' cannot accept the source (${describe(source)}).`);
			if (!produces(target))
				fail(method, `${what} '${label}' cannot produce the target (${describe(target)}).`);
			return { kind: 'call', callee: call.callee, argument: { kind: 'source' } };
		}

		if (!accepts(checker.getNonNullableType(from)))
			fail(method, `Mapping method '${label}' cannot accept elements of type ${describe(from)}.`);
		if (!produces(checker.getNonNullableType(to)))
			fail(
				method,
				`Mapping method '${label}' cannot produce elements of target ${describe(target)}.`,
			);

		const mapped = copy.mapElements(call.callee, { kind: 'source' }, from, to);
		if (!mapped) {
			fail(
				method,
				`Elements of type ${describe(from)} allow null or undefined, but the target elements (${describe(to)}) do not.`,
			);
		}
		return mapped;
	}

	/** An ignored target must be fine without a value: optional, or a class field with a default. */
	function assertIgnorable(property: TypeScript.Symbol, scope: ObjectScope): void {
		if (property.flags & ts.SymbolFlags.Optional) return;
		const declaration = property.valueDeclaration;
		if (
			scope.isClass &&
			declaration &&
			ts.isPropertyDeclaration(declaration) &&
			(declaration.initializer ||
				types.hasFlag(types.getSymbolType(property), ts.TypeFlags.Undefined))
		)
			return;
		fail(
			scope.method,
			`Target '${property.name}' cannot be ignored: it is required and has no default. Make it optional${scope.isClass ? ' or give it an initializer' : ''}.`,
		);
	}

	function planField(
		property: TypeScript.Symbol,
		rule: Rule | undefined,
		scope: ObjectScope,
	): FieldPlan | undefined {
		const { method } = scope;
		if (rule?.kind === 'ignore') {
			assertIgnorable(property, scope);
			return undefined;
		}

		const targetType = types.getSymbolType(property);
		if (types.isUnsupportedType(targetType))
			fail(method, `Target '${property.name}' has an unsupported type.`);

		const sourcePath = rule?.source ?? [property.name];
		const [sourceName, ...rest] = sourcePath;
		if (rest.length)
			fail(method, `Nested source paths such as '${sourcePath.join('.')}' are not supported yet.`);

		// `.` maps from the whole source, which no field access or optionality applies to.
		const what = sourceName === undefined ? 'the source' : `field '${sourceName}'`;
		const sourceLabel = sourceName === undefined ? 'the source' : `'${sourceName}'`;
		const sourceProperty =
			sourceName === undefined ? undefined : scope.sourceProperties.get(sourceName);
		if (sourceName !== undefined && !sourceProperty)
			fail(
				method,
				`Unmapped target '${property.name}': source field '${sourceName}' is missing. Add @map ${property.name} = sourceField, or @ignore ${property.name} if the target is optional.`,
			);

		const sourceType =
			sourceProperty === undefined ? scope.sourceType : types.getSymbolType(sourceProperty);
		if (types.isUnsupportedType(sourceType))
			fail(method, `Source ${what} has an unsupported type.`);

		// Captured before expression is rewritten, so a guard never wraps a conversion.
		const access: Expr =
			sourceName === undefined ? { kind: 'source' } : { kind: 'access', field: sourceName };
		const sourceOptional = Boolean(
			sourceProperty && sourceProperty.flags & ts.SymbolFlags.Optional,
		);
		const targetOptional = Boolean(property.flags & ts.SymbolFlags.Optional);
		// Reading an optional property yields `T | undefined`, even under
		// exactOptionalPropertyTypes, where the symbol type drops that member.
		const readType = sourceOptional
			? checker.getNullableType(sourceType, ts.TypeFlags.Undefined)
			: sourceType;
		const targetNull = types.hasFlag(targetType, ts.TypeFlags.Null);
		const targetUndefined = types.hasFlag(targetType, ts.TypeFlags.Undefined);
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
					`Field '${property.name}': ${reason}; make the target optional or allow null or undefined, or add a converter.`,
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

		if (rule?.kind === 'map' && rule.via) {
			const label = formatMethodRef(rule.via);
			const call = calls.resolve(rule.via, method, scope.mapperClass, scope.file);
			const parameterType = parameterTypeOf(call);
			const accepts = (value: TypeScript.Type): boolean =>
				parameterType !== undefined && checker.isTypeAssignableTo(value, parameterType);
			const returned = checker.getReturnTypeOfSignature(call.signature);
			const produces = (expected: TypeScript.Type): boolean =>
				!types.isUnsupportedType(returned) && checker.isTypeAssignableTo(returned, expected);

			if (!call.generated) {
				// Handwritten converters stay exact: the value is passed as declared.
				if (!accepts(readType))
					fail(method, `Converter '${label}' cannot accept ${what} (${describe(readType)}).`);
				if (!produces(targetType))
					fail(
						method,
						`Converter '${label}' cannot produce target '${property.name}' (${describe(targetType)}).`,
					);
				expression = { kind: 'call', callee: call.callee, argument: access };
			} else {
				// A generated mapping method cannot declare a nullable parameter, so
				// the call site drops the empty case instead of passing it on.
				const input = checker.getNonNullableType(readType);
				const fromElement = types.elementTypeOf(input);
				const toElement = types.elementTypeOf(checker.getNonNullableType(targetType));
				const mustProduce = (expected: TypeScript.Type, which: string): void => {
					if (!produces(expected))
						fail(
							method,
							`Mapping method '${label}' cannot produce ${which} '${property.name}' (${describe(targetType)}).`,
						);
				};

				let mapped: Expr;
				if (accepts(input)) {
					mustProduce(targetType, 'target');
					mapped = { kind: 'call', callee: call.callee, argument: access };
				} else if (fromElement && toElement && accepts(checker.getNonNullableType(fromElement))) {
					mustProduce(checker.getNonNullableType(toElement), 'elements of target');
					const elements = copy.mapElements(call.callee, access, fromElement, toElement);
					if (!elements)
						fail(
							method,
							`Field '${property.name}': elements of ${sourceLabel} allow null or undefined, but the target elements (${describe(toElement)}) do not.`,
						);
					mapped = elements;
				} else {
					fail(
						method,
						fromElement
							? `Mapping method '${label}' cannot accept ${what} (${describe(input)}) or its elements (${describe(fromElement)}).`
							: `Mapping method '${label}' cannot accept ${what} (${describe(input)}).`,
					);
				}

				expression = mapped;
				if (types.isEmpty(readType))
					lift(
						{ kind: 'present', argument: access },
						whenPresent(mapped),
						`'${label}' cannot receive ${describe(readType)}`,
					);
			}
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
						`Field '${property.name}' needs an explicit rule: @map ${property.name} = method(${sourceName ?? '.'}), where method is a mapping method or a converter.`,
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
						`Field '${property.name}': ${describe(readType)} is not assignable to ${describe(targetType)}; add a converter.`,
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
				else if (targetOptional && sourceOptional && sourceName !== undefined)
					guard = { kind: 'has', field: sourceName };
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

		const scope: ObjectScope = {
			method,
			mapperClass,
			file,
			sourceType: source,
			sourceProperties,
			isClass: constructor !== undefined,
		};
		const rules = collectRules(method, properties);
		const fields: FieldPlan[] = [];
		for (const property of properties) {
			const field = diagnostics.collect(() => planField(property, rules.get(property.name), scope));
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
			fail(mapperClass, 'A mapper cannot declare constructors or instance fields.');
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

	/** A class that is not a mapper but carries a tag spelled almost like @mapper was meant to be one. */
	function checkMapperTag(declaration: TypeScript.ClassDeclaration): void {
		if (!hasModifier(ts, declaration, ts.SyntaxKind.AbstractKeyword)) return;
		for (const tag of jsDocTags(ts, declaration)) {
			const name = tag.tagName.text;
			if (suggest(name, ['mapper'])) fail(tag, `Unknown tag '@${name}'. Did you mean '@mapper'?`);
		}
	}

	const plans: FilePlan[] = [];
	for (const file of mappedFiles) {
		const mappers: MapperPlan[] = [];
		for (const statement of file.statements) {
			if (!ts.isClassDeclaration(statement)) continue;
			if (!isMapper(ts, statement)) {
				diagnostics.collect(() => checkMapperTag(statement));
				continue;
			}
			const mapper = diagnostics.collect(() => planMapper(statement, file));
			if (mapper) mappers.push(mapper);
		}
		if (!mappers.length) continue;

		plans.push({
			fileName: file.fileName,
			text: file.text,
			mappers,
			imports: imports.forFile(file.fileName),
		});
	}
	return plans;
}
