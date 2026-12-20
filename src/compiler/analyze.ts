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

	/** Where a value is converted: a field of an object mapping, or the whole list of a list mapping. */
	interface Site {
		method: TypeScript.MethodDeclaration;
		mapperClass: TypeScript.ClassDeclaration;
		file: TypeScript.SourceFile;
		/** `Field 'users'` or `Method 'toDtos'`. */
		subject: string;
		/** `target 'users'` or `the target`. */
		targetLabel: string;
		/** `field 'users'` or `the source`. */
		what: string;
		/** `'users'` or `the source`. */
		sourceLabel: string;
		/** The rule that would settle it. */
		hint: string;
		access: Expr;
		readType: TypeScript.Type;
		targetType: TypeScript.Type;
		targetOptional: boolean;
	}

	interface Outcome {
		expression: Expr;
		/** When set, the value is emitted conditionally rather than assigned. */
		guard?: Guard;
	}

	/** How a method takes the value: whole or per element, as declared or with empty values kept away from it. */
	interface Fit {
		level: number;
		whole: boolean;
		bridge: boolean;
		/** The type the method receives, for telling an exact declaration from a structural match. */
		input: TypeScript.Type;
	}

	// Optional targets are omitted rather than assigned, so the result does not
	// depend on exactOptionalPropertyTypes; a required key cannot be omitted.
	function liftEmpty(
		site: Site,
		outcome: Outcome,
		present: Guard,
		build: (empty: Empty) => Expr,
		reason: string,
	): void {
		if (site.targetOptional) outcome.guard = present;
		else if (types.hasFlag(site.targetType, ts.TypeFlags.Undefined))
			outcome.expression = build('undefined');
		else if (types.hasFlag(site.targetType, ts.TypeFlags.Null)) outcome.expression = build('null');
		else
			fail(
				site.method,
				`${site.subject}: ${reason}; make the target optional or allow null or undefined, or add a converter.`,
			);
	}

	const whenPresent =
		(site: Site, call: Expr) =>
		(empty: Empty): Expr => ({
			kind: 'ifPresent',
			test: site.access,
			then: call,
			otherwise: { kind: 'literal', text: empty },
		});

	/** `any` and `unknown` say nothing about the value, so only a parameter declared for that takes them. */
	function accepts(value: TypeScript.Type, parameter: TypeScript.Type | undefined): boolean {
		if (parameter === undefined) return false;
		if (types.isOpaque(value)) return types.isOpaque(parameter);
		return checker.isTypeAssignableTo(value, parameter);
	}

	function parameterTypeOf(signature: TypeScript.Signature): TypeScript.Type | undefined {
		return signature.parameters.length === 1
			? types.getSymbolType(signature.parameters[0])
			: undefined;
	}

	/** The whole value as declared comes first, then with empty values bridged, then the elements the same way. */
	function fitOf(site: Site, parameter: TypeScript.Type | undefined): Fit | undefined {
		const input = checker.getNonNullableType(site.readType);
		if (accepts(site.readType, parameter))
			return { level: 0, whole: true, bridge: false, input: site.readType };
		if (accepts(input, parameter)) return { level: 1, whole: true, bridge: true, input };
		const element = types.elementTypeOf(input);
		if (!element) return undefined;
		if (accepts(element, parameter))
			return { level: 2, whole: false, bridge: false, input: element };
		const bare = checker.getNonNullableType(element);
		if (accepts(bare, parameter)) return { level: 3, whole: false, bridge: true, input: bare };
		return undefined;
	}

	/** What the method's result has to fit: the target, or one of its elements. */
	function expectedOf(site: Site, fit: Fit): TypeScript.Type | undefined {
		if (fit.whole) return site.targetType;
		const element = types.elementTypeOf(checker.getNonNullableType(site.targetType));
		return element && checker.getNonNullableType(element);
	}

	function produces(site: Site, signature: TypeScript.Signature, fit: Fit): boolean {
		const returned = checker.getReturnTypeOfSignature(signature);
		const expected = expectedOf(site, fit);
		return (
			expected !== undefined &&
			!types.isUnsupportedType(returned) &&
			checker.isTypeAssignableTo(returned, expected)
		);
	}

	/** Lower is better: a method declared for the field's own types beats a structural look-alike, then how it takes the value. */
	function rank(site: Site, signature: TypeScript.Signature, fit: Fit): number {
		const parameter = parameterTypeOf(signature);
		const returned = checker.getReturnTypeOfSignature(signature);
		const expected = expectedOf(site, fit);
		const exactParameter = parameter === fit.input;
		const exactReturn =
			returned === expected ||
			(expected !== undefined && returned === checker.getNonNullableType(expected));
		return (exactParameter ? 0 : 4) + (exactReturn ? 0 : 4) + fit.level;
	}

	/** Call a method that fits, bridging the empty cases the target's way. */
	function applyCall(site: Site, outcome: Outcome, callee: string, label: string, fit: Fit): void {
		const reason = `'${label}' cannot receive ${describe(site.readType)}`;
		if (fit.whole) {
			const call: Expr = { kind: 'call', callee, argument: site.access };
			outcome.expression = call;
			if (fit.bridge && types.isEmpty(site.readType))
				liftEmpty(
					site,
					outcome,
					{ kind: 'present', argument: site.access },
					whenPresent(site, call),
					reason,
				);
			return;
		}

		const fromElement = types.elementTypeOf(checker.getNonNullableType(site.readType));
		const toElement = types.elementTypeOf(checker.getNonNullableType(site.targetType));
		if (!fromElement || !toElement)
			fail(site.method, `${site.subject}: expected arrays on both sides.`);
		const mapped = copy.mapElements(callee, site.access, fromElement, toElement, fit.bridge);
		if (!mapped)
			fail(
				site.method,
				`${site.subject}: elements of ${site.sourceLabel} allow null or undefined, but the target elements (${describe(toElement)}) do not.`,
			);
		outcome.expression = mapped;
		if (types.isEmpty(site.readType))
			liftEmpty(
				site,
				outcome,
				{ kind: 'present', argument: site.access },
				whenPresent(site, mapped),
				reason,
			);
	}

	/** A method named in a rule has to fit; the message says how it does not. */
	function applyExplicit(site: Site, outcome: Outcome, call: ResolvedCall, label: string): void {
		const kind = call.generated ? 'Mapping method' : 'Converter';
		const fit = fitOf(site, parameterTypeOf(call.signature));
		if (!fit) {
			const element = types.elementTypeOf(checker.getNonNullableType(site.readType));
			fail(
				site.method,
				`${kind} '${label}' cannot accept ${site.what} (${describe(site.readType)})${element ? ` or its elements (${describe(element)})` : ''}.`,
			);
		}
		if (!produces(site, call.signature, fit))
			fail(
				site.method,
				`${kind} '${label}' cannot produce ${fit.whole ? site.targetLabel : `elements of ${site.targetLabel}`} (${describe(site.targetType)}).`,
			);
		applyCall(site, outcome, call.callee, label, fit);
	}

	/** Find the one method whose types fit: this mapper's methods first, then the other mappers' mapping methods. */
	function infer(site: Site, outcome: Outcome): void {
		const pair = `${describe(site.readType)} to ${describe(site.targetType)}`;
		for (const tier of calls.candidates(site.mapperClass)) {
			const fitting = tier.flatMap((candidate) => {
				const fit = fitOf(site, parameterTypeOf(candidate.signature));
				// A method handed its own whole source would call itself forever; a field of it ends with the data.
				if (!fit || (site.access.kind === 'source' && candidate.declaration === site.method))
					return [];
				if (!produces(site, candidate.signature, fit)) return [];
				return [{ candidate, fit, rank: rank(site, candidate.signature, fit) }];
			});
			if (!fitting.length) continue;

			const best = Math.min(...fitting.map((entry) => entry.rank));
			const winners = fitting.filter((entry) => entry.rank === best);
			const [winner] = winners;
			if (winners.length > 1 || !winner) {
				// Two mappers may share a name; then only the file tells them apart.
				const labels = winners.map(({ candidate }) => candidate.label);
				const named = winners.map(({ candidate }) =>
					labels.filter((label) => label === candidate.label).length > 1
						? `${candidate.label} in ${candidate.owner.getSourceFile().fileName}`
						: candidate.label,
				);
				fail(
					site.method,
					`${site.subject}: several methods map ${pair}: ${named.join(', ')}. Name one with ${site.hint}.`,
				);
			}
			const callee = calls.calleeFor(winner.candidate, site.mapperClass, site.file);
			applyCall(site, outcome, callee, winner.candidate.label, winner.fit);
			return;
		}
		fail(
			site.method,
			`${site.subject}: nothing maps ${pair}. Add a mapping method or converter for those types, or name one with ${site.hint}.`,
		);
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

		const site: Site = {
			method,
			mapperClass,
			file,
			subject: `Method '${method.name.getText()}'`,
			targetLabel: 'the target',
			what: 'the source',
			sourceLabel: 'the source',
			hint: '@map . = method(.)',
			access: { kind: 'source' },
			readType: source,
			targetType: target,
			targetOptional: false,
		};
		const outcome: Outcome = { expression: site.access };

		const ref = elementRule(method);
		if (ref) {
			applyExplicit(
				site,
				outcome,
				calls.resolve(ref, method, mapperClass, file),
				formatMethodRef(ref),
			);
			return outcome.expression;
		}
		const copied = copy.copyArray(source, target, site.access, 0);
		if (copied) return copied;
		infer(site, outcome);
		return outcome.expression;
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
		const sourceProperty =
			sourceName === undefined ? undefined : scope.sourceProperties.get(sourceName);
		if (sourceName !== undefined && !sourceProperty)
			fail(
				method,
				`Unmapped target '${property.name}': source field '${sourceName}' is missing. Add @map ${property.name} = sourceField, or @ignore ${property.name} if the target is optional.`,
			);

		const sourceType =
			sourceProperty === undefined ? scope.sourceType : types.getSymbolType(sourceProperty);
		// An `any` or `unknown` source can still go through a method declared to take `unknown`.
		const opaque = types.isOpaque(sourceType);
		if (types.isUnsupportedType(sourceType) && !opaque)
			fail(method, `Source ${what} has an unsupported type.`);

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
		const site: Site = {
			method,
			mapperClass: scope.mapperClass,
			file: scope.file,
			subject: `Field '${property.name}'`,
			targetLabel: `target '${property.name}'`,
			what,
			sourceLabel: sourceName === undefined ? 'the source' : `'${sourceName}'`,
			hint: `@map ${property.name} = method(${sourceName ?? '.'})`,
			access,
			readType,
			targetType,
			targetOptional,
		};
		const outcome: Outcome = { expression: access };
		const present: Guard = { kind: 'present', argument: access };

		if (rule?.kind === 'map' && rule.via) {
			const call = calls.resolve(rule.via, method, scope.mapperClass, scope.file);
			applyExplicit(site, outcome, call, formatMethodRef(rule.via));
		} else if (opaque) {
			infer(site, outcome);
		} else {
			const copied = copy.copyArray(
				checker.getNonNullableType(readType),
				checker.getNonNullableType(targetType),
				access,
				0,
			);
			const payloadFits =
				types.canCopyDirectly(sourceType) &&
				types.canCopyDirectly(targetType) &&
				// Compare payloads; null/undefined differences are bridged below, not rejected.
				checker.isTypeAssignableTo(
					checker.getNonNullableType(readType),
					checker.getNonNullableType(targetType),
				);
			const mismatch = `${describe(readType)} is not assignable to ${describe(targetType)}`;

			if (copied) {
				outcome.expression = copied;
				if (types.isEmpty(readType))
					liftEmpty(site, outcome, present, whenPresent(site, copied), mismatch);
			} else if (payloadFits) {
				// Absence alone is handled by the `in` guard; a declared `undefined` is not.
				const absenceOnly = sourceOptional && !types.hasFlag(sourceType, ts.TypeFlags.Undefined);
				const targetNull = types.hasFlag(targetType, ts.TypeFlags.Null);
				const liftNull = types.hasFlag(readType, ts.TypeFlags.Null) && !targetNull;
				const liftUndefined =
					types.hasFlag(readType, ts.TypeFlags.Undefined) &&
					!types.hasFlag(targetType, ts.TypeFlags.Undefined) &&
					!(targetOptional && absenceOnly);

				if (liftNull || liftUndefined)
					liftEmpty(
						site,
						outcome,
						{ kind: targetNull ? 'defined' : 'present', argument: access },
						(empty) => ({ kind: 'coalesce', argument: access, empty }),
						mismatch,
					);
				else if (targetOptional && sourceOptional && sourceName !== undefined)
					outcome.guard = { kind: 'has', field: sourceName };
			} else {
				infer(site, outcome);
			}
		}

		const plan: FieldPlan = { target: property.name, expression: outcome.expression };
		if (outcome.guard) plan.guard = outcome.guard;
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
