import type TypeScript from '@typescript/typescript6';

import { parseRule } from './annotations.js';
import { createCallResolver, formatMethodRef, type ResolvedCall } from './calls.js';
import type { AnalysisContext } from './context.js';
import { createCopyPlanner } from './copy.js';
import type { Diagnostics } from './diagnostics.js';
import { createImportRegistry } from './imports.js';
import type {
	Expr,
	FieldPlan,
	FilePlan,
	Guard,
	MapperPlan,
	MethodPlan,
	MethodRef,
	Operand,
	Path,
	Rule,
} from './model.js';
import { hasModifier, isMapper, jsDocTags, suggest, tagText } from './syntax.js';
import { createTargetAnalysis } from './targets.js';
import { createTypeTools } from './types.js';

const RULE_TAGS = ['map', 'default', 'ignore', 'inverse', 'patch'] as const;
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
	/** The source parameters; one is `source`, several keep their names. */
	roots: Root[];
	isClass: boolean;
	/** Assign into an existing target instead of building one. */
	update: boolean;
	rules: [Rule, TypeScript.JSDocTag][];
	/** Sources named by `@map . = path`, whose fields fill same-named targets before the source's own. */
	flattened: Flattened[];
	ignored: Set<string>;
	/** `@ignore *`: a target without a source is left out when it can be. */
	ignoreUnmapped: boolean;
	/** `@patch`: an update leaves a target alone when its source is undefined. */
	patch: boolean;
	/** The target path this scope builds: empty for the method's target, `['address']` for a nested one. */
	prefix: Path;
}

interface Root {
	/** Undefined for the single source, which generated code calls `source`. */
	name?: string;
	type: TypeScript.Type;
	properties: ReadonlyMap<string, TypeScript.Symbol>;
	access: Expr;
}

interface Flattened {
	path: Path;
	type: TypeScript.Type;
	tag: TypeScript.JSDocTag;
	/** Some target field is filled from it; one that none is has no effect. */
	used: boolean;
}

/** The rules one target field carries. */
interface FieldRules {
	map?: Extract<Rule, { kind: 'map' }>;
	/** Where the map rule is written, for errors about it. */
	mapTag?: TypeScript.JSDocTag;
	default?: string;
	/** Rules on the fields of this target, with its own name taken off: `@map address.city = city`. */
	nested?: [Rule, TypeScript.JSDocTag][];
}

/** A source path read from a parameter, with empty values bridged along the way. */
interface Resolved {
	access: Expr;
	readType: TypeScript.Type;
	/** The last segment's property, when the path has one. */
	symbol?: TypeScript.Symbol;
	root: Root;
	/** The path within the root, without the parameter name. */
	fieldPath: Path;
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
	const options = program.getCompilerOptions();
	const ctx: AnalysisContext = { ts, checker, options, roots, diagnostics, types, imports };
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
			if (
				name === 'map' ||
				name === 'default' ||
				name === 'ignore' ||
				name === 'inverse' ||
				name === 'patch'
			) {
				try {
					rules.push([parseRule(name, tagText(tag)), tag]);
				} catch (error) {
					fail(tag, error instanceof Error ? error.message : String(error));
				}
				continue;
			}
			const removed = REMOVED_TAGS.get(name);
			if (removed) fail(tag, removed);
			const hint = suggest(name, RULE_TAGS);
			if (hint) fail(tag, `Unknown tag '@${name}'. Did you mean '@${hint}'?`);
		}
		return rules;
	}

	/** The parameter a path starts in: named outright when there are several, or the one holding its first field. */
	function rootOf(scope: ObjectScope, path: Path, node: TypeScript.Node): [Root, Path] {
		const [first] = path;
		const named = scope.roots.find((root) => root.name === first);
		if (named) return [named, path.slice(1)];
		const [only] = scope.roots;
		if (only && scope.roots.length === 1) return [only, path];
		if (first === undefined)
			fail(
				node,
				`With several source parameters, '.' names none of them; write ${scope.roots.map((root) => `'${root.name}'`).join(' or ')}.`,
			);
		const holders = scope.roots.filter((root) => root.properties.has(first));
		const [holder, second] = holders;
		if (second)
			fail(
				node,
				`Field '${first}' is found in several places: ${holders.map((root) => `'${root.name}.${first}'`).join(', ')}. Name the parameter, as '${second.name}.${first}'.`,
			);
		if (!holder)
			fail(
				node,
				`Source path '${path.join('.')}' is missing: no parameter has a field '${first}'.`,
			);
		return [holder, path];
	}

	/** Follow a path through a source parameter; a segment behind an empty value reads as undefined. */
	function resolvePath(scope: ObjectScope, path: Path, node: TypeScript.Node): Resolved {
		const [root, fieldPath] = rootOf(scope, path, node);
		const prefix = path.length - fieldPath.length;
		let current = root.type;
		let access: Expr = root.access;
		let symbol: TypeScript.Symbol | undefined;
		fieldPath.forEach((segment, index) => {
			const bare = checker.getNonNullableType(current);
			const property = checker.getPropertyOfType(bare, segment);
			if (!property)
				fail(
					node,
					`Source path '${path.slice(0, prefix + index + 1).join('.')}' is missing: ${describe(bare)} has no field '${segment}'.`,
				);
			let type = types.getSymbolType(property);
			// Reading an optional property, or through an empty value, yields `T | undefined`.
			const chained = types.isEmpty(current) && (index > 0 || root.access.kind === 'param');
			if (property.flags & ts.SymbolFlags.Optional || chained)
				type = checker.getNullableType(type, ts.TypeFlags.Undefined);
			access =
				index === 0 && root.access.kind === 'source'
					? { kind: 'access', field: segment }
					: { kind: 'access', field: segment, from: access, optional: chained };
			current = type;
			symbol = property;
		});
		const resolved: Resolved = { access, readType: current, root, fieldPath };
		if (symbol) resolved.symbol = symbol;
		return resolved;
	}

	function collectRules(
		scope: ObjectScope,
		properties: readonly TypeScript.Symbol[],
	): Map<string, FieldRules> {
		const fields = new Map<string, FieldRules>();
		const known = (name: string): boolean => properties.some((p) => p.name === name);
		const entry = (name: string): FieldRules => {
			let rules = fields.get(name);
			if (!rules) {
				rules = {};
				fields.set(name, rules);
			}
			return rules;
		};

		const label = (name: string): string => [...scope.prefix, name].join('.');
		const nest = (name: string, rule: Rule, tag: TypeScript.JSDocTag): void => {
			if (!known(name)) fail(tag, `Unknown target field '${label(name)}'.`);
			(entry(name).nested ??= []).push([rule, tag]);
		};

		for (const [rule, tag] of scope.rules) {
			if (rule.kind === 'inverse') continue;
			if (rule.kind === 'patch') {
				if (!scope.update) fail(tag, '@patch applies to update methods.');
				if (scope.patch) fail(tag, 'Duplicate @patch.');
				scope.patch = true;
				continue;
			}
			if (rule.kind === 'ignoreUnmapped') {
				if (scope.ignoreUnmapped) fail(tag, 'Duplicate @ignore *.');
				scope.ignoreUnmapped = true;
				continue;
			}
			if (rule.kind === 'ignore' || rule.kind === 'default') {
				const [name, ...rest] = rule.target;
				if (name === undefined || !known(name))
					fail(tag, `Unknown target field '${label(name ?? '')}'.`);
				if (rest.length) {
					nest(name, { ...rule, target: rest }, tag);
					continue;
				}
				if (rule.kind === 'ignore') {
					if (scope.ignored.has(name)) fail(tag, `Duplicate @ignore for '${label(name)}'.`);
					scope.ignored.add(name);
				} else {
					const rules = entry(name);
					if (rules.default !== undefined) fail(tag, `Duplicate @default for '${label(name)}'.`);
					rules.default = rule.value;
				}
				continue;
			}

			if (rule.target.kind === 'literal')
				fail(
					tag,
					`${rule.target.text} is a value, not a field; value rules belong on a method between two literal unions.`,
				);
			const [name, ...rest] = rule.target.path;
			if (name === undefined) {
				// `@map . = user`: target fields are filled from `user` before the source itself.
				if (rule.via || rule.source.kind !== 'path' || !rule.source.path.length)
					fail(tag, "'.' as the target takes a source path to flatten, as @map . = user.");
				const { readType } = resolvePath(scope, rule.source.path, tag);
				scope.flattened.push({ path: rule.source.path, type: readType, tag, used: false });
				continue;
			}
			if (!known(name)) fail(tag, `Unknown target field '${label(name)}'.`);
			if (rest.length) {
				nest(name, { ...rule, target: { kind: 'path', path: rest } }, tag);
				continue;
			}
			const rules = entry(name);
			if (rules.map) fail(tag, `Duplicate rule for '${label(name)}'.`);
			rules.map = rule;
			rules.mapTag = tag;
		}

		for (const [name, rules] of fields) {
			const [first] = rules.nested ?? [];
			if (first && (rules.map || rules.default !== undefined))
				fail(
					rules.mapTag ?? first[1],
					`Field '${label(name)}' has a rule of its own and rules for its fields; keep one.`,
				);
			// A same-named field is copied without a rule, unless a flattened source competes for it.
			// Inside a nested target the rule is what asks for the target to be built.
			const { map, mapTag } = rules;
			if (
				!scope.prefix.length &&
				map &&
				mapTag &&
				!map.via &&
				map.source.kind === 'path' &&
				map.source.path.length === 1 &&
				map.source.path[0] === name &&
				!scope.flattened.length
			)
				fail(
					mapTag,
					`'${name} = ${name}' changes nothing: a field of the same name is copied without a rule.`,
				);
		}
		for (const name of scope.ignored)
			if (fields.has(name))
				fail(scope.method, `Field '${label(name)}' is both mapped and ignored.`);
		return fields;
	}

	/** Flattening a source no target field reads from has no effect. */
	function checkFlattened(scope: ObjectScope): void {
		for (const { path, tag, used } of scope.flattened)
			if (!used)
				fail(tag, `'. = ${path.join('.')}' flattens nothing: no target field is filled from it.`);
	}

	/** The one rule a list mapping method may carry: `@map . = mappingMethod(.)`. */
	function elementRule(method: TypeScript.MethodDeclaration): MethodRef | undefined {
		let found: MethodRef | undefined;
		for (const [rule, tag] of rulesOf(method)) {
			if (rule.kind === 'inverse')
				fail(tag, '@inverse applies to object and value mapping methods, not list methods.');
			if (rule.kind === 'ignoreUnmapped') fail(tag, '@ignore * applies to object mapping methods.');
			if (rule.kind === 'patch') fail(tag, '@patch applies to object update methods.');
			if (
				rule.kind !== 'map' ||
				rule.target.kind !== 'path' ||
				rule.target.path.length ||
				rule.source.kind !== 'path' ||
				rule.source.path.length ||
				!rule.via ||
				rule.arguments
			)
				fail(
					tag,
					'A list mapping method maps elements, not fields: write @map . = mappingMethod(.).',
				);
			if (found) fail(tag, 'Duplicate rule for the elements.');
			found = rule.via;
		}
		return found;
	}

	/** The TypeScript type of a literal written in a rule. */
	function literalTypeOf(text: string): TypeScript.Type {
		if (text.startsWith('"')) return checker.getStringLiteralType(JSON.parse(text) as string);
		if (text === 'true') return checker.getTrueType();
		if (text === 'false') return checker.getFalseType();
		if (text === 'null') return checker.getNullType();
		return checker.getNumberLiteralType(Number(text));
	}

	/** A union of string or number literals, as a Prisma enum or a status type is declared. */
	function isValueSet(type: TypeScript.Type): boolean {
		const members = type.isUnion() ? type.types : [type];
		return members.every(
			(member) =>
				member.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral) &&
				!(member.flags & ts.TypeFlags.EnumLiteral),
		);
	}

	function isEnum(type: TypeScript.Type): boolean {
		return (type.isUnion() ? type.types : [type]).some(
			(member) => member.flags & ts.TypeFlags.EnumLiteral,
		);
	}

	/** Each literal of a value set, keyed by its value, as JavaScript source. */
	function valuesOf(type: TypeScript.Type): Map<string | number, string> {
		const values = new Map<string | number, string>();
		for (const member of type.isUnion() ? type.types : [type]) {
			if (member.isStringLiteral()) values.set(member.value, JSON.stringify(member.value));
			else if (member.isNumberLiteral()) values.set(member.value, String(member.value));
		}
		return values;
	}

	/** A value named in a rule: `Done`, `"in progress"` or `2`. */
	function valueOf(operand: Operand, tag: TypeScript.JSDocTag): string | number {
		if (operand.kind === 'path') {
			const [name, ...rest] = operand.path;
			if (name === undefined || rest.length)
				fail(tag, 'A value rule names one value on each side: @map targetValue = sourceValue.');
			return name;
		}
		if (operand.text.startsWith('"')) return JSON.parse(operand.text) as string;
		const number = Number(operand.text);
		if (Number.isNaN(number)) fail(tag, `${operand.text} is not a string or number value.`);
		return number;
	}

	/** Map every source value to a target value: the same value, or the one a rule names. */
	function planValues(
		method: TypeScript.MethodDeclaration,
		rules: [Rule, TypeScript.JSDocTag][],
		source: TypeScript.Type,
		target: TypeScript.Type,
	): [string, string][] {
		const sourceValues = valuesOf(source);
		const targetValues = valuesOf(target);
		const explicit = new Map<string | number, string>();
		for (const [rule, tag] of rules) {
			if (rule.kind === 'inverse') continue;
			if (rule.kind === 'ignoreUnmapped') fail(tag, '@ignore * applies to object mapping methods.');
			if (rule.kind === 'patch') fail(tag, '@patch applies to object update methods.');
			if (rule.kind !== 'map' || rule.via)
				fail(
					tag,
					'A value mapping method maps values, not fields: write @map targetValue = sourceValue.',
				);
			const to = valueOf(rule.target, tag);
			const from = valueOf(rule.source, tag);
			const text = targetValues.get(to);
			if (text === undefined)
				fail(tag, `${JSON.stringify(to)} is not a value of ${describe(target)}.`);
			if (!sourceValues.has(from))
				fail(tag, `${JSON.stringify(from)} is not a value of ${describe(source)}.`);
			if (to === from)
				fail(tag, `'${text} = ${text}' changes nothing: a value of the same name maps on its own.`);
			if (explicit.has(from)) fail(tag, `Duplicate rule for source value ${JSON.stringify(from)}.`);
			explicit.set(from, text);
		}

		const entries: [string, string][] = [];
		const unmapped: string[] = [];
		for (const [value, text] of sourceValues) {
			const to = explicit.get(value) ?? targetValues.get(value);
			if (to === undefined) unmapped.push(text);
			else entries.push([text, to]);
		}
		if (unmapped.length)
			fail(
				method,
				`Method '${method.name.getText()}': source ${unmapped.length === 1 ? 'value' : 'values'} ${unmapped.join(', ')} ${unmapped.length === 1 ? 'has' : 'have'} no target value of the same name. Add @map targetValue = sourceValue for each.`,
			);
		return entries;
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
		/** From `@default`: what an empty source value becomes, instead of what the target type says. */
		defaultValue?: string;
		/** The name a method result is held in when it decides whether the field appears. */
		binding?: string;
	}

	interface Outcome {
		expression: Expr;
		/** When set, the value is emitted conditionally rather than assigned. */
		guard?: Guard;
		bind?: { name: string; value: Expr };
		usedDefault?: boolean;
	}

	/** How a method takes the value: whole or per element, as declared or with empty values kept away from it. */
	interface Fit {
		level: number;
		whole: boolean;
		bridge: boolean;
		/** The type the method receives, for telling an exact declaration from a structural match. */
		input: TypeScript.Type;
	}

	/**
	 * What an empty source value becomes: it passes through when the target takes it, a `null`
	 * the target lacks becomes `undefined` and the other way round, and an optional target is
	 * left out for `undefined` and absence, and for `null` unless it allows `null`. Omitting
	 * rather than assigning `undefined` keeps the result the same with and without
	 * exactOptionalPropertyTypes.
	 */
	function liftEmpty(
		site: Site,
		outcome: Outcome,
		present: Guard,
		build: (fallback: Expr) => Expr,
		reason: string,
	): void {
		const literal = (text: string): Expr => ({ kind: 'literal', text });
		const targetNull = types.hasFlag(site.targetType, ts.TypeFlags.Null);
		const targetUndefined = types.hasFlag(site.targetType, ts.TypeFlags.Undefined);
		const keepNull = targetNull && types.hasFlag(site.readType, ts.TypeFlags.Null);
		if (site.defaultValue !== undefined) {
			outcome.expression = build(literal(site.defaultValue));
			outcome.usedDefault = true;
		} else if (site.targetOptional) {
			if (keepNull) {
				outcome.expression = build(literal('null'));
				outcome.guard = { kind: 'defined', argument: site.access };
			} else outcome.guard = present;
		} else if (targetUndefined && targetNull) outcome.expression = build(site.access);
		else if (targetUndefined) outcome.expression = build(literal('undefined'));
		else if (targetNull) outcome.expression = build(literal('null'));
		else
			fail(
				site.method,
				`${site.subject}: ${reason}; make the target optional or allow null or undefined, or add a converter.`,
			);
	}

	const whenPresent =
		(site: Site, call: Expr) =>
		(fallback: Expr): Expr => ({
			kind: 'ifPresent',
			test: site.access,
			then: call,
			otherwise: fallback,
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
		const element = types.collectionOf(input)?.element;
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
		const element = types.collectionOf(checker.getNonNullableType(site.targetType))?.element;
		return element && checker.getNonNullableType(element);
	}

	function produces(site: Site, signature: TypeScript.Signature, fit: Fit): boolean {
		const returned = checker.getReturnTypeOfSignature(signature);
		const expected = expectedOf(site, fit);
		if (expected === undefined || types.isUnsupportedType(returned)) return false;
		if (checker.isTypeAssignableTo(returned, expected)) return true;
		// An optional target is left out when the method has nothing for it.
		return (
			site.targetOptional &&
			fit.whole &&
			site.binding !== undefined &&
			checker.isTypeAssignableTo(checker.getNonNullableType(returned), expected)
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
	function applyCall(
		site: Site,
		outcome: Outcome,
		callee: string,
		label: string,
		fit: Fit,
		signature: TypeScript.Signature,
	): void {
		const reason = `'${label}' cannot receive ${describe(site.readType)}`;
		if (fit.whole) {
			const call: Expr = { kind: 'call', callee, arguments: [site.access] };
			outcome.expression = call;
			if (fit.bridge && types.isEmpty(site.readType))
				liftEmpty(
					site,
					outcome,
					{ kind: 'present', argument: site.access },
					whenPresent(site, call),
					reason,
				);
			// The method decides: an empty result leaves an optional target out, computed once,
			// with or without exactOptionalPropertyTypes.
			const returned = checker.getReturnTypeOfSignature(signature);
			if (site.targetOptional && site.binding !== undefined && types.isEmpty(returned)) {
				const held: Expr = { kind: 'item', name: site.binding };
				const value: Expr = outcome.guard
					? {
							kind: 'ifPresent',
							test: site.access,
							then: outcome.expression,
							otherwise: { kind: 'literal', text: 'undefined' },
						}
					: outcome.expression;
				outcome.bind = { name: site.binding, value };
				outcome.expression = held;
				outcome.guard = { kind: 'present', argument: held };
			}
			return;
		}

		const from = types.collectionOf(checker.getNonNullableType(site.readType));
		const to = types.collectionOf(checker.getNonNullableType(site.targetType));
		if (!from || !to || !copy.sameShape(from, to))
			fail(
				site.method,
				`${site.subject}: ${describe(site.readType)} and ${describe(site.targetType)} must be the same kind of collection, an array, Set, Map or record, with keys that carry over.`,
			);
		const mapped = copy.mapElements(callee, site.access, from, to, fit.bridge);
		if (!mapped)
			fail(
				site.method,
				`${site.subject}: elements of ${site.sourceLabel} allow null or undefined, but the target elements (${describe(to.element)}) do not.`,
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
		const count = call.signature.parameters.length;
		if (count !== 1)
			fail(
				site.method,
				`${kind} '${label}' takes ${count} parameters; the rule gives one. Name each argument, as ${site.hint.replace(/method\((.*)\)$/, `${label}($1, ...)`)}.`,
			);
		const fit = fitOf(site, parameterTypeOf(call.signature));
		if (!fit) {
			const element = types.collectionOf(checker.getNonNullableType(site.readType))?.element;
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
		applyCall(site, outcome, call.callee, label, fit, call.signature);
	}

	/**
	 * Call a method with several arguments, each a source path read as declared. An empty
	 * argument the method does not take makes the result empty, the target's way.
	 */
	function applyArguments(
		site: Site,
		outcome: Outcome,
		call: ResolvedCall,
		label: string,
		rest: readonly Resolved[],
		nullary: boolean,
	): void {
		const kind = call.generated ? 'Mapping method' : 'Converter';
		const parameters = call.signature.parameters.map((parameter) => types.getSymbolType(parameter));
		const values = [
			...(nullary ? [] : [{ access: site.access, readType: site.readType, what: site.what }]),
			...rest.map((resolved) => {
				const name = [resolved.root.name, ...resolved.fieldPath].filter(Boolean).join('.');
				return {
					access: resolved.access,
					readType: resolved.readType,
					what: name ? `field '${name}'` : 'the source',
				};
			}),
		];
		if (parameters.length !== values.length)
			fail(
				site.method,
				`${kind} '${label}' takes ${parameters.length} parameters; the rule gives ${values.length || 'none'}.`,
			);

		const bridged: typeof values = [];
		values.forEach((value, index) => {
			const parameter = parameters[index]!;
			if (accepts(value.readType, parameter)) return;
			if (
				types.isEmpty(value.readType) &&
				accepts(checker.getNonNullableType(value.readType), parameter)
			) {
				bridged.push(value);
				return;
			}
			fail(
				site.method,
				`${kind} '${label}' cannot accept ${value.what} (${describe(value.readType)}) as argument ${index + 1} (${describe(parameter)}).`,
			);
		});
		const fit: Fit = { level: 0, whole: true, bridge: bridged.length > 0, input: site.readType };
		if (!produces(site, call.signature, fit))
			fail(
				site.method,
				`${kind} '${label}' cannot produce ${site.targetLabel} (${describe(site.targetType)}).`,
			);

		const literal = (text: string): Expr => ({ kind: 'literal', text });
		const callExpr: Expr = {
			kind: 'call',
			callee: call.callee,
			arguments: values.map((value) => value.access),
		};
		const build = (fallback: Expr): Expr =>
			bridged.reduceRight<Expr>(
				(then, value) => ({ kind: 'ifPresent', test: value.access, then, otherwise: fallback }),
				callExpr,
			);
		if (bridged.length && site.defaultValue !== undefined) {
			outcome.expression = build(literal(site.defaultValue));
			outcome.usedDefault = true;
		} else if (bridged.length && !site.targetOptional) {
			if (types.hasFlag(site.targetType, ts.TypeFlags.Undefined))
				outcome.expression = build(literal('undefined'));
			else if (types.hasFlag(site.targetType, ts.TypeFlags.Null))
				outcome.expression = build(literal('null'));
			else
				fail(
					site.method,
					`${site.subject}: '${label}' is not called when ${bridged.map((value) => value.what).join(' or ')} is empty; make the target optional or allow null or undefined, or add a converter.`,
				);
		} else outcome.expression = bridged.length ? build(literal('undefined')) : callExpr;

		// The result is held once when it decides whether the field appears.
		const returned = checker.getReturnTypeOfSignature(call.signature);
		if (
			site.targetOptional &&
			site.binding !== undefined &&
			(bridged.length || types.isEmpty(returned))
		) {
			const held: Expr = { kind: 'item', name: site.binding };
			outcome.bind = { name: site.binding, value: outcome.expression };
			outcome.expression = held;
			outcome.guard = { kind: 'present', argument: held };
		}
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
			applyCall(
				site,
				outcome,
				callee,
				winner.candidate.label,
				winner.fit,
				winner.candidate.signature,
			);
			return;
		}
		const converter = converterHint(site);
		fail(
			site.method,
			`${site.subject}: nothing maps ${pair}. ${
				converter
					? `Add a converter such as ${converter} to the mapper, or a mapping method,`
					: 'Add a mapping method or converter for those types,'
			} or name one with ${site.hint}.`,
		);
	}

	/** A converter signature that would settle the site, when both types are short enough to name. */
	function converterHint(site: Site): string | undefined {
		let from = checker.getNonNullableType(site.readType);
		let to = checker.getNonNullableType(site.targetType);
		// Collections of the same kind are mapped element by element, so the converter takes an element.
		for (;;) {
			const fromCollection = types.collectionOf(from);
			const toCollection = types.collectionOf(to);
			if (!fromCollection || !toCollection || !copy.sameShape(fromCollection, toCollection)) break;
			from = checker.getNonNullableType(fromCollection.element);
			to = checker.getNonNullableType(toCollection.element);
		}
		const fromText = describe(from);
		const toText = describe(to);
		if (/[{}<>|'"\n]/.test(fromText + toText) || fromText.length + toText.length > 60)
			return undefined;
		const stem = (type: TypeScript.Type, text: string): string => {
			const named = (type.aliasSymbol ?? type.symbol)?.name;
			return (named && !named.startsWith('__') ? named : text).replace(/\W/g, '');
		};
		const fromStem = stem(from, fromText);
		const toStem = stem(to, toText);
		if (!fromStem || !toStem) return undefined;
		const name = `${fromStem[0]!.toLowerCase()}${fromStem.slice(1)}To${toStem[0]!.toUpperCase()}${toStem.slice(1)}`;
		return `${name}(value: ${fromText}): ${toText}`;
	}

	function planList(
		method: TypeScript.MethodDeclaration,
		source: TypeScript.Type,
		target: TypeScript.Type,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): Expr {
		const from = types.collectionOf(source);
		const to = types.collectionOf(target);
		if (!from || !to) {
			fail(
				method,
				`A list mapping method must have an array source and an array target; received ${describe(source)} and ${describe(target)}.`,
			);
		}
		if (!copy.sameShape(from, to))
			fail(
				method,
				`A list mapping method maps a collection to one of the same kind; received ${describe(source)} and ${describe(target)}.`,
			);
		if (types.isUnsupportedType(from.element) || types.isUnsupportedType(to.element)) {
			fail(
				method,
				`Method '${method.name.getText()}': elements of ${describe(source)} or ${describe(target)} are any, unknown, never or a type parameter, which say nothing to map by. Declare them, or map the list with a converter.`,
			);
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
		const copied = copy.copyCollection(source, target, site.access, 0);
		if (copied) return copied;
		infer(site, outcome);
		return outcome.expression;
	}

	/** Each position of a tuple is its own value: copied, or mapped by the method for its types. */
	function planTuple(site: Site, outcome: Outcome): boolean {
		const input = checker.getNonNullableType(site.readType);
		const fromElements = types.tupleElementsOf(input);
		const toElements = types.tupleElementsOf(checker.getNonNullableType(site.targetType));
		if (!fromElements || !toElements) return false;
		if (fromElements.length !== toElements.length)
			fail(
				site.method,
				`${site.subject}: ${describe(input)} has ${fromElements.length} elements, but ${describe(site.targetType)} has ${toElements.length}.`,
			);

		const elements = fromElements.map((readType, index): Expr => {
			const targetType = toElements[index]!;
			const access: Expr = { kind: 'index', from: site.access, index };
			const element: Site = {
				...site,
				subject: `${site.subject}, element ${index}`,
				targetLabel: `element ${index} of ${site.targetLabel}`,
				what: `element ${index} of ${site.what}`,
				sourceLabel: `element ${index} of ${site.sourceLabel}`,
				access,
				readType,
				targetType,
				targetOptional: false,
			};
			delete element.defaultValue;
			const copied = copy.copyCollection(
				checker.getNonNullableType(readType),
				checker.getNonNullableType(targetType),
				access,
				0,
			);
			const result: Outcome = { expression: access };
			if (copied) {
				result.expression = copied;
				if (types.isEmpty(readType))
					liftEmpty(
						element,
						result,
						{ kind: 'present', argument: access },
						whenPresent(element, copied),
						`${describe(readType)} is not assignable to ${describe(targetType)}`,
					);
			} else if (
				types.canCopyDirectly(readType) &&
				types.canCopyDirectly(targetType) &&
				checker.isTypeAssignableTo(
					checker.getNonNullableType(readType),
					checker.getNonNullableType(targetType),
				)
			) {
				if (!checker.isTypeAssignableTo(readType, targetType))
					liftEmpty(
						element,
						result,
						{ kind: 'present', argument: access },
						(fallback) => ({ kind: 'coalesce', argument: access, fallback }),
						`${describe(readType)} is not assignable to ${describe(targetType)}`,
					);
			} else infer(element, result);
			return result.expression;
		});

		const tuple: Expr = { kind: 'tuple', elements };
		outcome.expression = tuple;
		if (types.isEmpty(site.readType))
			liftEmpty(
				site,
				outcome,
				{ kind: 'present', argument: site.access },
				whenPresent(site, tuple),
				`${describe(site.readType)} is not assignable to ${describe(site.targetType)}`,
			);
		return true;
	}

	/** The field every member of a union declares with a literal of its own. */
	function discriminantOf(
		members: readonly TypeScript.Type[],
	): { field: string; values: Map<TypeScript.Type, string> } | undefined {
		const [first] = members;
		if (!first) return undefined;
		for (const property of checker.getPropertiesOfType(first)) {
			const values = new Map<TypeScript.Type, string>();
			const seen = new Set<string>();
			for (const member of members) {
				const symbol = checker.getPropertyOfType(member, property.name);
				const type = symbol && types.getSymbolType(symbol);
				const text = type && caseText(type);
				if (text === undefined || seen.has(text)) break;
				seen.add(text);
				values.set(member, text);
			}
			if (values.size === members.length) return { field: property.name, values };
		}
		return undefined;
	}

	/** A literal type as the `case` label that selects it; undefined for anything else. */
	function caseText(type: TypeScript.Type): string | undefined {
		if (type.flags & ts.TypeFlags.EnumLiteral) return undefined;
		if (type.isStringLiteral()) return JSON.stringify(type.value);
		if (type.isNumberLiteral()) return String(type.value);
		if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type);
		return undefined;
	}

	/** A union source: each member goes to the method for its types, or the one a rule names. */
	function planSwitch(
		method: TypeScript.MethodDeclaration,
		source: TypeScript.UnionType,
		target: TypeScript.Type,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): { discriminant: string; cases: { value: string; expression: Expr }[] } {
		for (const member of source.types)
			targets.getObjectProperties(member, method, `Member ${describe(member)} of the source`);
		const discriminant = discriminantOf(source.types);
		if (!discriminant)
			fail(
				method,
				`A union source needs a discriminant: a field every member declares with a literal value of its own. ${describe(source)} has none.`,
			);
		const { field, values } = discriminant;

		const named = new Map<string, [MethodRef, TypeScript.JSDocTag]>();
		for (const [rule, tag] of rulesOf(method)) {
			if (
				rule.kind !== 'map' ||
				!rule.via ||
				rule.source.kind !== 'path' ||
				rule.source.path.length
			)
				fail(
					tag,
					`On a union source, a rule reads @map value = method(.): the method for the member whose '${field}' is that value.`,
				);
			const value = valueOf(rule.target, tag);
			const text = typeof value === 'string' ? JSON.stringify(value) : String(value);
			if (![...values.values()].includes(text))
				fail(tag, `${text} is not a value of '${field}' in ${describe(source)}.`);
			if (named.has(text)) fail(tag, `Duplicate rule for '${field}' ${text}.`);
			named.set(text, [rule.via, tag]);
		}

		const cases = source.types.map((member) => {
			const value = values.get(member)!;
			const site: Site = {
				method,
				mapperClass,
				file,
				subject: `Member with ${field} ${value}`,
				targetLabel: 'the target',
				what: `the member with ${field} ${value}`,
				sourceLabel: 'the source',
				hint: `@map ${value} = method(.)`,
				access: { kind: 'source' },
				readType: member,
				targetType: target,
				targetOptional: false,
			};
			const outcome: Outcome = { expression: site.access };
			const rule = named.get(value);
			if (rule) {
				const [ref] = rule;
				applyExplicit(
					site,
					outcome,
					calls.resolve(ref, method, mapperClass, file),
					formatMethodRef(ref),
				);
			} else infer(site, outcome);
			return { value, expression: outcome.expression };
		});
		return { discriminant: field, cases };
	}

	/** A target is fine without a value when it is optional, already there, or a class field with a default. */
	function isIgnorable(property: TypeScript.Symbol, scope: ObjectScope): boolean {
		if (scope.update || property.flags & ts.SymbolFlags.Optional) return true;
		const declaration = property.valueDeclaration;
		return Boolean(
			scope.isClass &&
			declaration &&
			ts.isPropertyDeclaration(declaration) &&
			(declaration.initializer ||
				types.hasFlag(types.getSymbolType(property), ts.TypeFlags.Undefined)),
		);
	}

	function assertIgnorable(property: TypeScript.Symbol, scope: ObjectScope): void {
		if (isIgnorable(property, scope)) return;
		fail(
			scope.method,
			`Target '${property.name}' cannot be ignored: it is required and has no default. Make it optional${scope.isClass ? ' or give it an initializer' : ''}.`,
		);
	}

	/** Where a target field's value comes from: its own rule, a flattened source, or the same-named source field. */
	function locateSource(
		property: TypeScript.Symbol,
		rules: FieldRules | undefined,
		scope: ObjectScope,
	): Path | undefined {
		if (rules?.map?.source.kind === 'path') return rules.map.source.path;
		const name = property.name;
		// A parameter's name wins over a field of that name, as it does in a written path.
		if (scope.roots.some((root) => root.name === name)) return [name];
		const candidates: { path: Path; flattened?: Flattened }[] = [];
		for (const root of scope.roots)
			if (root.properties.has(name))
				candidates.push({ path: root.name === undefined ? [name] : [root.name, name] });
		for (const flattened of scope.flattened)
			if (checker.getPropertyOfType(checker.getNonNullableType(flattened.type), name))
				candidates.push({ path: [...flattened.path, name], flattened });
		const [first, second] = candidates;
		if (second)
			fail(
				scope.method,
				`Field '${[...scope.prefix, name].join('.')}' is found in several places: ${candidates.map(({ path }) => `'${path.join('.')}'`).join(', ')}. Name one with @map ${[...scope.prefix, name].join('.')} = ${second.path.join('.')}.`,
			);
		if (first?.flattened) first.flattened.used = true;
		return first?.path;
	}

	/** A target built from rules on its own fields, as `@map address.city = city`; the rest follow the usual rules. */
	function planNested(
		property: TypeScript.Symbol,
		rules: [Rule, TypeScript.JSDocTag][],
		scope: ObjectScope,
	): FieldPlan {
		const prefix = [...scope.prefix, property.name];
		const name = prefix.join('.');
		const [, at] = rules[0]!;
		const type = checker.getNonNullableType(types.getSymbolType(property));
		if (type.symbol?.flags & ts.SymbolFlags.Class)
			fail(
				at,
				`Nested target '${name}' is a class; build it with a method, as @map ${name} = method(.).`,
			);
		const properties = targets.targetFields(type, at, false);
		if (!properties.length) fail(at, `Nested target '${name}' has no fields.`);
		// An update fills a nested object that is always there like the target itself; one that
		// may be missing is built fresh, since there may be nothing to fill.
		const update =
			scope.update &&
			!(property.flags & ts.SymbolFlags.Optional) &&
			!types.isEmpty(types.getSymbolType(property));
		const inner: ObjectScope = {
			...scope,
			rules,
			flattened: [],
			ignored: new Set(),
			update,
			patch: scope.patch && update,
			isClass: false,
			prefix,
		};
		const fields = planFields(inner, properties);
		const expression: Expr = { kind: 'object', fields };
		if (update) expression.update = true;
		return { target: property.name, expression };
	}

	/** Plan every target field of a scope; a flattening nothing reads from is then an error. */
	function planFields(scope: ObjectScope, properties: readonly TypeScript.Symbol[]): FieldPlan[] {
		const rules = collectRules(scope, properties);
		const before = diagnostics.entries.length;
		const fields: FieldPlan[] = [];
		for (const property of properties) {
			const field = diagnostics.collect(() => planField(property, rules.get(property.name), scope));
			if (field) fields.push(field);
		}
		// A field that failed may be the one that would have read from it.
		if (diagnostics.entries.length === before) checkFlattened(scope);
		return fields;
	}

	function planField(
		property: TypeScript.Symbol,
		rules: FieldRules | undefined,
		scope: ObjectScope,
	): FieldPlan | undefined {
		const { method } = scope;
		if (scope.ignored.has(property.name)) {
			assertIgnorable(property, scope);
			return undefined;
		}
		if (rules?.nested) return planNested(property, rules.nested, scope);

		const name = [...scope.prefix, property.name].join('.');
		const targetType = types.getSymbolType(property);
		if (types.isUnsupportedType(targetType))
			fail(
				method,
				`Target '${name}' is ${describe(targetType)}, which says nothing to map by. Declare a concrete type, or map it with a converter.`,
			);

		const map = rules?.map;
		// An error about a written rule points at the rule; the rest point at the method.
		const at = rules?.mapTag ?? method;
		if (map?.source.kind === 'literal') {
			if (rules?.default !== undefined)
				fail(at, `Field '${name}' is a constant and takes no @default.`);
			if (!checker.isTypeAssignableTo(literalTypeOf(map.source.text), targetType))
				fail(
					at,
					`Field '${name}': ${map.source.text} is not assignable to ${describe(targetType)}.`,
				);
			return { target: property.name, expression: { kind: 'literal', text: map.source.text } };
		}
		if (
			rules?.default !== undefined &&
			!checker.isTypeAssignableTo(literalTypeOf(rules.default), targetType)
		)
			fail(
				method,
				`Field '${name}': default ${rules.default} is not assignable to ${describe(targetType)}.`,
			);

		const path = locateSource(property, rules, scope);
		if (path === undefined) {
			if (scope.ignoreUnmapped && isIgnorable(property, scope)) return undefined;
			const where =
				scope.roots.length > 1
					? `no parameter has a field '${property.name}'`
					: `source field '${property.name}' is missing`;
			fail(
				method,
				`Unmapped target '${name}': ${where}. Add @map ${name} = sourceField, or @ignore ${name} if the target is optional.`,
			);
		}

		// `.` or a bare parameter name maps from the whole value, which no field access or optionality applies to.
		// A method taking nothing reads nothing; the first parameter stands in for the site.
		const nullary = map?.via !== undefined && map.arguments?.length === 0;
		const [firstRoot] = scope.roots;
		const resolved =
			nullary && firstRoot
				? { access: firstRoot.access, readType: firstRoot.type, root: firstRoot, fieldPath: [] }
				: resolvePath(scope, path, at);
		const { access, symbol, root, fieldPath } = resolved;
		const sourceName = path.length ? path.join('.') : undefined;
		const what = sourceName === undefined ? 'the source' : `field '${sourceName}'`;
		// In a patch an undefined source leaves the target alone, so the field is planned without it.
		const skipsUndefined = scope.patch && types.hasFlag(resolved.readType, ts.TypeFlags.Undefined);
		const readType = skipsUndefined ? withoutUndefined(resolved.readType) : resolved.readType;
		if (
			skipsUndefined &&
			rules?.default !== undefined &&
			!types.hasFlag(readType, ts.TypeFlags.Null)
		)
			fail(
				method,
				`@default for '${name}' is never used in a patch: an undefined ${what} leaves the target alone.`,
			);
		// The declared type of a direct field, before optionality is read into it.
		const sourceType = fieldPath.length === 1 && symbol ? types.getSymbolType(symbol) : readType;
		// An `any` or `unknown` source can still go through a method declared to take `unknown`.
		const opaque = types.isOpaque(sourceType);
		if (types.isUnsupportedType(sourceType) && !opaque)
			fail(
				method,
				`Source ${what} is ${describe(sourceType)}, which says nothing to map by. Declare a concrete type, or map it with a converter.`,
			);

		const sourceOptional =
			fieldPath.length === 1 && Boolean(symbol && symbol.flags & ts.SymbolFlags.Optional);
		const targetOptional = Boolean(property.flags & ts.SymbolFlags.Optional);
		const site: Site = {
			method,
			mapperClass: scope.mapperClass,
			file: scope.file,
			subject: `Field '${name}'`,
			targetLabel: `target '${name}'`,
			what,
			sourceLabel: sourceName === undefined ? 'the source' : `'${sourceName}'`,
			hint: `@map ${name} = method(${sourceName ?? '.'})`,
			access,
			readType,
			targetType,
			targetOptional,
			binding: `__mappergenValue_${name.replace(/\W/g, '_')}`,
		};
		if (rules?.default !== undefined) site.defaultValue = rules.default;
		const outcome: Outcome = { expression: access };
		const present: Guard = { kind: 'present', argument: access };

		if (map?.via) {
			const call = calls.resolve(map.via, method, scope.mapperClass, scope.file);
			const label = formatMethodRef(map.via);
			if (map.arguments)
				applyArguments(
					site,
					outcome,
					call,
					label,
					map.arguments.map((argument) => resolvePath(scope, argument, at)),
					nullary,
				);
			else applyExplicit(site, outcome, call, label);
		} else if (opaque) {
			infer(site, outcome);
		} else if (planTuple(site, outcome)) {
			// Each position is settled on its own.
		} else {
			const copied = copy.copyCollection(
				checker.getNonNullableType(readType),
				checker.getNonNullableType(targetType),
				access,
				0,
			);
			const payloadFits =
				types.isSameObject(readType, targetType) ||
				(types.canCopyDirectly(sourceType) &&
					types.canCopyDirectly(targetType) &&
					// Compare payloads; null/undefined differences are bridged below, not rejected.
					checker.isTypeAssignableTo(
						checker.getNonNullableType(readType),
						checker.getNonNullableType(targetType),
					));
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
				// An optional target is omitted for any empty value, with or without exactOptionalPropertyTypes.
				const liftUndefined =
					types.hasFlag(readType, ts.TypeFlags.Undefined) &&
					(targetOptional || !types.hasFlag(targetType, ts.TypeFlags.Undefined)) &&
					!(targetOptional && absenceOnly);

				if (liftNull || liftUndefined)
					liftEmpty(
						site,
						outcome,
						{ kind: targetNull ? 'defined' : 'present', argument: access },
						(fallback) => ({ kind: 'coalesce', argument: access, fallback }),
						mismatch,
					);
				else if (targetOptional && sourceOptional && fieldPath[0] !== undefined) {
					if (site.defaultValue !== undefined) {
						outcome.expression = {
							kind: 'coalesce',
							argument: access,
							fallback: { kind: 'literal', text: site.defaultValue },
						};
						outcome.usedDefault = true;
					} else {
						const has: Guard = { kind: 'has', field: fieldPath[0] };
						if (root.access.kind !== 'source') has.from = root.access;
						outcome.guard = has;
					}
				}
			} else {
				infer(site, outcome);
			}
		}

		if (site.defaultValue !== undefined && !outcome.usedDefault)
			fail(
				method,
				`@default for '${name}' is never used: ${what} (${describe(readType)}) is always present.`,
			);

		const plan: FieldPlan = { target: property.name, expression: outcome.expression };
		if (outcome.guard) plan.guard = outcome.guard;
		if (outcome.bind) plan.bind = outcome.bind;
		if (skipsUndefined) {
			plan.when = access;
			// Absence is what `when` tests; the guard would test it again.
			if (plan.guard?.kind === 'has') delete plan.guard;
		}
		return plan;
	}

	/** The type with `undefined` taken out and `null` kept. */
	function withoutUndefined(type: TypeScript.Type): TypeScript.Type {
		const bare = checker.getNonNullableType(type);
		return types.hasFlag(type, ts.TypeFlags.Null)
			? checker.getNullableType(bare, ts.TypeFlags.Null)
			: bare;
	}

	/** The method's own rules, with the renames of an `@inverse` sibling read the other way. */
	interface ClassRules {
		rules: [Rule, TypeScript.JSDocTag][];
		/** The rules some mapping method's target has a field for. */
		applied: Set<TypeScript.JSDocTag>;
	}

	/** Rules on the mapper itself, which apply to every mapping method whose target has the field. */
	function classRulesOf(mapperClass: TypeScript.ClassDeclaration): [Rule, TypeScript.JSDocTag][] {
		const rules: [Rule, TypeScript.JSDocTag][] = [];
		for (const tag of jsDocTags(ts, mapperClass)) {
			const name = tag.tagName.text;
			if (name === 'mapper') continue;
			if (name === 'inverse' || name === 'patch')
				fail(tag, `@${name} belongs on a mapping method.`);
			if (name !== 'map' && name !== 'default' && name !== 'ignore') {
				const removed = REMOVED_TAGS.get(name);
				if (removed) fail(tag, removed);
				const hint = suggest(name, RULE_TAGS);
				if (hint) fail(tag, `Unknown tag '@${name}'. Did you mean '@${hint}'?`);
				continue;
			}
			let rule: Rule;
			try {
				rule = parseRule(name, tagText(tag));
			} catch (error) {
				fail(tag, error instanceof Error ? error.message : String(error));
			}
			if (targetKey(rule) === undefined)
				fail(
					tag,
					`'@${name} ${tagText(tag)}' belongs on a mapping method; a rule on the mapper names a target field.`,
				);
			rules.push([rule, tag]);
		}
		return rules;
	}

	/** The target field a rule is about, as a path; undefined for a value, a flattening or `@ignore *`. */
	function targetKey(rule: Rule): string | undefined {
		if (rule.kind === 'map')
			return rule.target.kind === 'path' && rule.target.path.length
				? rule.target.path.join('.')
				: undefined;
		if (rule.kind === 'ignore' || rule.kind === 'default') return rule.target.join('.');
		return undefined;
	}

	/** The method's own rules, with the renames of an `@inverse` sibling read the other way and the mapper's rules where they fit. */
	function effectiveRules(
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		values: boolean,
		inherit?: { targets: ReadonlySet<string>; classRules: ClassRules },
	): [Rule, TypeScript.JSDocTag][] {
		const own = rulesOf(method);
		const inverses = own.filter(
			(entry): entry is [Extract<Rule, { kind: 'inverse' }>, TypeScript.JSDocTag] =>
				entry[0].kind === 'inverse',
		);
		let rules = own.filter(([rule]) => rule.kind !== 'inverse');
		const [inverse, duplicate] = inverses;
		if (duplicate) fail(duplicate[1], 'Duplicate @inverse.');

		// A target with a rule of its own is settled, along with the paths above and below it;
		// the sibling's and the mapper's rules fill in the rest.
		const keysOf = (kinds: Rule['kind'][]): string[] =>
			rules
				.filter(([rule]) => kinds.includes(rule.kind))
				.map(([rule]) => targetKey(rule))
				.filter((key): key is string => key !== undefined);
		const overlaps = (keys: string[], key: string): boolean =>
			keys.some((o) => o === key || o.startsWith(`${key}.`) || key.startsWith(`${o}.`));
		const ownKeys = keysOf(['map', 'ignore', 'default']);
		const settled = (key: string): boolean => overlaps(ownKeys, key);

		if (inverse) {
			const [{ method: name }, tag] = inverse;
			const sibling = mapperClass.members.find(
				(member): member is TypeScript.MethodDeclaration =>
					ts.isMethodDeclaration(member) &&
					ts.isIdentifier(member.name) &&
					member.name.text === name,
			);
			if (!sibling || !hasModifier(ts, sibling, ts.SyntaxKind.AbstractKeyword))
				fail(
					tag,
					`'${name}' is not a mapping method on ${mapperClass.name?.text ?? 'this mapper'}.`,
				);
			if (sibling === method) fail(tag, 'A method cannot be its own inverse.');
			const parameters = new Set(
				sibling.parameters.length > 1
					? sibling.parameters.map((parameter) => parameter.name.getText())
					: [],
			);
			// The mapper's rules reach the sibling too, so they come back the same way.
			const siblingTargets = inherit ? targetFieldsOf(sibling) : new Set<string>();
			const inherited = (inherit?.classRules.rules ?? []).filter(([rule]) =>
				siblingTargets.has(targetKey(rule)!.split('.')[0]!),
			);
			let mirrorable = 0;
			for (const [rule] of [...rulesOf(sibling), ...inherited]) {
				if (rule.kind !== 'map') continue;
				const mirrored = mirror(rule, values, parameters);
				if (!mirrored) continue;
				mirrorable++;
				if (!settled(operandKey(mirrored.target))) rules.push([mirrored, tag]);
			}
			if (!mirrorable)
				fail(
					tag,
					`'@inverse ${name}' changes nothing: '${name}' has no renames to read the other way.`,
				);
		}

		if (inherit) {
			const classKeys = new Set<string>();
			for (const [rule, tag] of inherit.classRules.rules) {
				const key = targetKey(rule)!;
				classKeys.add(key);
				if (!inherit.targets.has(key.split('.')[0]!)) continue;
				inherit.classRules.applied.add(tag);
				const repeat = own.find(([o]) => JSON.stringify(o) === JSON.stringify(rule));
				if (repeat) fail(repeat[1], `'${tagText(repeat[1])}' is already a rule on the mapper.`);
				// A `@default` and a `@map` for one field go together; `@ignore` takes both away.
				const overriding = keysOf(
					rule.kind === 'default' ? ['default', 'ignore'] : ['map', 'ignore'],
				);
				if (!overlaps(overriding, key)) rules.push([rule, tag]);
			}
			// `x = x` on the method takes the mapper's rule for `x` away and says nothing else.
			rules = rules.filter(
				([rule]) =>
					!(
						rule.kind === 'map' &&
						!rule.via &&
						rule.target.kind === 'path' &&
						rule.source.kind === 'path' &&
						rule.target.path.length === 1 &&
						rule.source.path.length === 1 &&
						rule.target.path[0] === rule.source.path[0] &&
						classKeys.has(rule.target.path[0]!)
					),
			);
		}
		return rules;
	}

	/** The fields of a mapping method's target: what it returns, or what an update fills. */
	function targetFieldsOf(method: TypeScript.MethodDeclaration): Set<string> {
		const signature = checker.getSignatureFromDeclaration(method);
		if (!signature) return new Set();
		const returned = checker.getReturnTypeOfSignature(signature);
		const first = signature.parameters[0];
		const target =
			returned.flags & ts.TypeFlags.Void && first ? types.getSymbolType(first) : returned;
		return new Set(
			checker.getPropertiesOfType(checker.getNonNullableType(target)).map((p) => p.name),
		);
	}

	function operandKey(operand: Operand): string {
		return operand.kind === 'literal' ? operand.text : operand.path.join('.');
	}

	/** A rename reads the same both ways, nested on either side; a constant, a flattening or a parameter does not. */
	function mirror(
		rule: Extract<Rule, { kind: 'map' }>,
		values: boolean,
		parameters: ReadonlySet<string>,
	): Extract<Rule, { kind: 'map' }> | undefined {
		const named = (operand: Operand): boolean =>
			operand.kind === 'literal' || operand.path.length > 0;
		if (!named(rule.target) || !named(rule.source)) return undefined;
		if (!values && rule.source.kind === 'literal') return undefined;
		// A path into one of several parameters names a place that does not exist the other way.
		if (rule.source.kind === 'path' && parameters.has(rule.source.path[0]!)) return undefined;
		// A converted field keeps its rename; the way back is found by its types or named.
		if (rule.via && operandKey(rule.target) === operandKey(rule.source)) return undefined;
		// Several arguments make one value; nothing splits it again.
		if (rule.arguments) return undefined;
		return { kind: 'map', target: rule.source, source: rule.target };
	}

	function isReadonlyArray(type: TypeScript.Type): boolean {
		return type.symbol?.name === 'ReadonlyArray';
	}

	function planMethod(
		method: TypeScript.ClassElement,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
		classRules: ClassRules,
	): MethodPlan {
		if (
			!ts.isMethodDeclaration(method) ||
			!ts.isIdentifier(method.name) ||
			method.typeParameters?.length ||
			hasModifier(ts, method, ts.SyntaxKind.ProtectedKeyword) ||
			hasModifier(ts, method, ts.SyntaxKind.PrivateKeyword) ||
			!method.parameters.length ||
			!method.type ||
			method.parameters.some(
				(parameter) =>
					!parameter.type ||
					!ts.isIdentifier(parameter.name) ||
					parameter.questionToken ||
					parameter.dotDotDotToken ||
					parameter.initializer,
			)
		) {
			fail(
				method,
				'Mapping methods must be public, non-generic, with required typed parameters and an explicit return type.',
			);
		}

		const signature = checker.getSignatureFromDeclaration(method);
		if (!signature) fail(method, 'Unable to resolve mapping signature.');
		const parameterTypes = signature.parameters.map((parameter) => types.getSymbolType(parameter));
		const returned = checker.getReturnTypeOfSignature(signature);

		// A method that returns nothing updates its first parameter from the rest.
		const update = Boolean(returned.flags & ts.TypeFlags.Void);
		if (update && method.parameters.length < 2)
			fail(
				method,
				'An update method takes the target first and then the source: update(target: Dto, source: Row): void.',
			);
		const sourceParameters = method.parameters.slice(update ? 1 : 0);
		const sourceTypes = parameterTypes.slice(update ? 1 : 0);
		const single = sourceParameters.length === 1;
		const target = update ? parameterTypes[0]! : returned;
		const names = sourceParameters.map(
			(parameter) => (parameter.name as TypeScript.Identifier).text,
		);
		if (update && !single && names.includes('target'))
			fail(
				method,
				"In an update method with several sources, 'target' is the first parameter; rename the source.",
			);

		// One source with fields is read field by field as `source`. Several keep their names, and
		// so does a lone source without fields (a scalar, an array, a nullable object), used whole.
		const named = !single || !targets.isShape(sourceTypes[0]!);
		// Whole, a lone `any` (an unresolved import) or tuple says nothing to map by.
		if (
			single &&
			named &&
			(types.isOpaque(sourceTypes[0]!) ||
				types.isUnsupportedType(sourceTypes[0]!) ||
				types.tupleElementsOf(sourceTypes[0]!))
		)
			targets.getObjectProperties(sourceTypes[0]!, sourceParameters[0]!, 'Source');
		const declared = (parameter: TypeScript.ParameterDeclaration, name: string): string =>
			`${name}: ${parameter.type!.getText()}`;
		const parameters = [
			...(update ? [declared(method.parameters[0]!, 'target')] : []),
			...sourceParameters.map((parameter, index) =>
				declared(parameter, named ? names[index]! : 'source'),
			),
		];
		const range = {
			declaration: `${method.name.text}(${parameters.join(', ')}): ${method.type.getText()}`,
			start: method.getStart(),
			end: method.end,
		};

		const [source] = sourceTypes;
		const isCollection = (type: TypeScript.Type): boolean => types.collectionOf(type) !== undefined;
		// An array target makes a list method; an array source alone is a value used whole.
		if (single && source && isCollection(target)) {
			if (update && (types.collectionOf(target)?.kind !== 'array' || isReadonlyArray(target)))
				fail(
					method,
					`An update replaces the contents of an array; ${describe(target)} cannot be filled in place, so return it instead.`,
				);
			const plan: MethodPlan = {
				kind: 'list',
				...range,
				expression: planList(method, source, target, mapperClass, file),
			};
			if (update) plan.update = true;
			return plan;
		}
		if (!single && isCollection(target))
			fail(method, 'A list mapping method takes one source parameter.');
		if (single && source && isValueSet(source) && isValueSet(target)) {
			if (update) fail(method, 'Values cannot be updated in place; return the value instead.');
			return {
				kind: 'values',
				...range,
				entries: planValues(method, effectiveRules(method, mapperClass, true), source, target),
			};
		}
		if (
			single &&
			source &&
			(isValueSet(source) || isEnum(source)) &&
			(isValueSet(target) || isEnum(target))
		)
			fail(
				method,
				'TypeScript enums are not supported in value mappings yet; declare the values as a string literal union, or use a converter.',
			);

		if (
			single &&
			source &&
			source.isUnion() &&
			source.types.every((member) => member.flags & ts.TypeFlags.Object)
		) {
			if (update)
				fail(
					method,
					'An update from a union source is not supported; return the result instead, as toDto(source: Shape): ShapeDto.',
				);
			return { kind: 'switch', ...range, ...planSwitch(method, source, target, mapperClass, file) };
		}

		const roots: Root[] = sourceParameters.map((_parameter, index) => {
			const type = sourceTypes[index]!;
			const name = names[index]!;
			const bare = checker.getNonNullableType(type);
			const properties = new Map(
				(targets.isShape(bare) ? checker.getPropertiesOfType(bare) : []).map((property) => [
					property.name,
					property,
				]),
			);
			return named
				? { name, type, properties, access: { kind: 'param', name } }
				: { type, properties, access: { kind: 'source' } };
		});
		const constructor = update ? undefined : targets.classConstructor(target, method);
		const isClass = update
			? Boolean(target.symbol?.flags & ts.SymbolFlags.Class)
			: constructor !== undefined;
		const properties = targets.targetFields(target, method, isClass);
		if (!properties.length)
			fail(
				method,
				`${describe(target)} has no fields to map; a target needs at least one public data field.`,
			);
		const constructorParameters = constructor?.parameters ?? [];
		const byConstructor = new Set(constructorParameters.map((parameter) => parameter.name));
		if (isClass)
			for (const property of properties) {
				if (!targets.isReadonly(property) || byConstructor.has(property.name)) continue;
				fail(
					method,
					update
						? `Class target field '${property.name}' is readonly and cannot be updated; @ignore it or drop readonly.`
						: `Class target field '${property.name}' is readonly and no constructor parameter is named '${property.name}'; a readonly field is set through the constructor.`,
				);
			}

		const scope: ObjectScope = {
			method,
			mapperClass,
			file,
			roots,
			isClass,
			update,
			rules: effectiveRules(method, mapperClass, false, {
				targets: new Set(properties.map((property) => property.name)),
				classRules,
			}),
			flattened: [],
			ignored: new Set(),
			ignoreUnmapped: false,
			patch: false,
			prefix: [],
		};
		const fields = planFields(scope, properties);

		// A constructor parameter takes the field of its name; the rest are assigned afterwards.
		const args = constructorParameters.map((parameter): FieldPlan => {
			const index = fields.findIndex((field) => field.target === parameter.name);
			if (index >= 0) return fields.splice(index, 1)[0]!;
			const property = properties.find((candidate) => candidate.name === parameter.name);
			if (!property)
				fail(
					method,
					`Constructor parameter '${parameter.name}' matches no public field of ${describe(target)}; constructor arguments are matched to fields by name.`,
				);
			if (!parameter.optional)
				fail(method, `Field '${parameter.name}' cannot be ignored: the constructor requires it.`);
			return { target: parameter.name, expression: { kind: 'literal', text: 'undefined' } };
		});

		const plan: MethodPlan = { kind: 'object', ...range, fields };
		if (constructor) plan.construct = constructor.construct;
		if (args.length) plan.args = args;
		if (update) plan.update = true;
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

		const classRules: ClassRules = {
			rules: diagnostics.collect(() => classRulesOf(mapperClass)) ?? [],
			applied: new Set(),
		};
		const methods: MethodPlan[] = [];
		let declared = 0;
		for (const member of mapperClass.members) {
			if (!hasModifier(ts, member, ts.SyntaxKind.AbstractKeyword)) continue;
			declared++;
			const method = diagnostics.collect(() => planMethod(member, mapperClass, file, classRules));
			if (method) methods.push(method);
		}
		if (!declared) fail(mapperClass, 'A mapper must declare at least one abstract mapping method.');
		// A method that failed may be the one the rule was for.
		if (methods.length === declared) {
			complete.add(mapperClass);
			for (const [rule, tag] of classRules.rules)
				if (!classRules.applied.has(tag))
					diagnostics.collect(() =>
						fail(
							tag,
							`'${tagText(tag)}' changes nothing: no mapping method has a target '${targetKey(rule)!.split('.')[0]}'.`,
						),
					);
		}

		return { name: mapperClass.name.text, end: mapperClass.end, methods };
	}

	/** Whether the class's own code calls `this.name` anywhere. */
	function calledInClass(mapperClass: TypeScript.ClassDeclaration, name: string): boolean {
		const visit = (node: TypeScript.Node): boolean =>
			(ts.isPropertyAccessExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ThisKeyword &&
				node.name.text === name) ||
			(ts.isElementAccessExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ThisKeyword &&
				ts.isStringLiteral(node.argumentExpression) &&
				node.argumentExpression.text === name) ||
			ts.forEachChild(node, visit) === true;
		return visit(mapperClass);
	}

	/** A protected converter nothing reaches is dead code; a public one may be called from outside. */
	function checkConverters(mapperClass: TypeScript.ClassDeclaration): void {
		for (const member of mapperClass.members) {
			if (
				!ts.isMethodDeclaration(member) ||
				!ts.isIdentifier(member.name) ||
				!member.body ||
				!hasModifier(ts, member, ts.SyntaxKind.ProtectedKeyword) ||
				hasModifier(ts, member, ts.SyntaxKind.StaticKeyword) ||
				member.typeParameters?.length ||
				calls.isUsed(member) ||
				calledInClass(mapperClass, member.name.text)
			)
				continue;
			const name = member.name.text;
			diagnostics.collect(() =>
				fail(
					member.name,
					`Converter '${name}' is never used: no rule names it and no field has its types. Remove it, or name it with @map target = ${name}(source).`,
				),
			);
		}
	}

	/** A class that is not a mapper but carries a tag spelled almost like @mapper was meant to be one. */
	function checkMapperTag(declaration: TypeScript.ClassDeclaration): void {
		if (!hasModifier(ts, declaration, ts.SyntaxKind.AbstractKeyword)) return;
		for (const tag of jsDocTags(ts, declaration)) {
			const name = tag.tagName.text;
			if (suggest(name, ['mapper'])) fail(tag, `Unknown tag '@${name}'. Did you mean '@mapper'?`);
		}
	}

	const complete = new Set<TypeScript.ClassDeclaration>();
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
	// Only once every mapper is planned is it known what nothing calls.
	if (diagnostics.entries.length === 0)
		for (const mapperClass of complete) checkConverters(mapperClass);
	return plans;
}
