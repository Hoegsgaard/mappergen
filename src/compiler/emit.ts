import { resolve } from 'node:path';

import MagicString from 'magic-string';

import {
	type CollectionKind,
	type Expr,
	type FieldPlan,
	type FilePlan,
	type GeneratedMapper,
	type Guard,
	type MethodPlan,
} from './model.js';

/**
 * Loops over a Set, Map or record, declared once per generated file when used. They are
 * several times faster than `Array.from` and `Object.fromEntries`, and typed so the file's
 * own typecheck still sees what each element becomes.
 */
const HELPERS = {
	set: `function __mappergenSet<I, O>(input: ReadonlySet<I>, map: (item: I) => O): Set<O> {
  const out = new Set<O>();
  for (const item of input) out.add(map(item));
  return out;
}`,
	map: `function __mappergenMap<K, I, O>(input: ReadonlyMap<K, I>, map: (item: I) => O): Map<K, O> {
  const out = new Map<K, O>();
  for (const [key, item] of input) out.set(key, map(item));
  return out;
}`,
	record: `function __mappergenRecord<T extends object, O>(input: T, map: (item: T[keyof T]) => O): { [key: string]: O } {
  const out: { [key: string]: O } = {};
  const items = input as unknown as { [key: string]: T[keyof T] };
  for (const key of Object.keys(input)) out[key] = map(items[key]!);
  return out;
}`,
};
type Helper = keyof typeof HELPERS;

/** The helpers the file being emitted calls. */
let helpersUsed = new Set<Helper>();

function printCopy(of: CollectionKind, argument: string): string {
	switch (of) {
		case 'array':
			return `[...${argument}]`;
		case 'set':
			return `new Set(${argument})`;
		case 'map':
			return `new Map(${argument})`;
		case 'record':
			return `{ ...${argument} }`;
	}
}

function printMap(of: CollectionKind, argument: string, item: string, body: string): string {
	if (of === 'array') return `${argument}.map((${item}) => ${body})`;
	helpersUsed.add(of);
	const helper = { set: '__mappergenSet', map: '__mappergenMap', record: '__mappergenRecord' }[of];
	return `${helper}(${argument}, (${item}) => ${body})`;
}

interface SourceEdit {
	start: number;
	end: number;
	text: string;
}

export function printExpr(expr: Expr): string {
	switch (expr.kind) {
		case 'source':
			return 'source';
		case 'param':
			return expr.name;
		case 'access':
			return `${expr.from ? printExpr(expr.from) : 'source'}${expr.optional ? '?.' : ''}[${JSON.stringify(expr.field)}]`;
		case 'item':
			return expr.name;
		case 'literal':
			return expr.text;
		case 'call':
			return `${expr.callee}(${expr.arguments.map(printExpr).join(', ')})`;
		case 'copy':
			return printCopy(expr.of, printExpr(expr.argument));
		case 'map':
			return printMap(expr.of, printExpr(expr.argument), expr.item, printExpr(expr.body));
		case 'index':
			return `${printExpr(expr.from)}[${expr.index}]`;
		case 'tuple':
			return `[${expr.elements.map(printExpr).join(', ')}]`;
		case 'object':
			return `{ ${expr.fields.map((field) => printProperty(field).trim()).join(' ')} }`;
		case 'coalesce':
			return `${printExpr(expr.argument)} ?? ${printExpr(expr.fallback)}`;
		case 'ifPresent':
			return `${printExpr(expr.test)} != null ? ${printExpr(expr.then)} : ${printExpr(expr.otherwise)}`;
		case 'ifAbsent':
			return `${printExpr(expr.test)} == null ? ${printExpr(expr.then)} : ${printExpr(expr.otherwise)}`;
	}
}

export function printGuard(guard: Guard): string {
	switch (guard.kind) {
		case 'present':
			return `${printExpr(guard.argument)} != null`;
		case 'defined':
			return `${printExpr(guard.argument)} !== undefined`;
		case 'has':
			return `${JSON.stringify(guard.field)} in ${guard.from ? printExpr(guard.from) : 'source'}`;
	}
}

/** A constructor argument: the value, or undefined when its guard fails. */
function printArgument({ expression, guard }: FieldPlan): string {
	const value = printExpr(expression);
	return guard ? `${printGuard(guard)} ? ${value} : undefined` : value;
}

/** One property of an object literal, spread in only when its guard holds. */
function printProperty({ target, expression, guard }: FieldPlan): string {
	return guard
		? `      ...(${printGuard(guard)} ? { ${JSON.stringify(target)}: ${printExpr(expression)} } : {}),`
		: `      ${JSON.stringify(target)}: ${printExpr(expression)},`;
}

/** The values computed once before the fields are set, nested targets included. */
function bindingsOf(fields: readonly FieldPlan[]): string {
	return fields
		.flatMap((field) => [
			...(field.bind ? [`    const ${field.bind.name} = ${printExpr(field.bind.value)};\n`] : []),
			...(field.expression.kind === 'object'
				? [bindingsOf(field.expression.fields.filter((f) => !f.when))]
				: []),
		])
		.join('');
}

/**
 * Assignments into an existing object. The target ends up as a fresh mapping would leave it: a
 * field a fresh mapping omits is removed. In a patch, a field whose source is undefined is left
 * as it was, its binding included. A nested object that is already there is filled the same way.
 */
function printUpdates(fields: readonly FieldPlan[], into: string): string[] {
	return fields.flatMap(({ target, expression, guard, when, bind }) => {
		const key = `${into}[${JSON.stringify(target)}]`;
		if (expression.kind === 'object' && expression.update)
			return printUpdates(expression.fields, key);
		const assignment = `${key} = ${printExpr(expression)};`;
		const statement = guard
			? `if (${printGuard(guard)}) { ${assignment} } else { delete ${key}; }`
			: assignment;
		if (!when) return [`    ${statement}`];
		const held = bind ? `const ${bind.name} = ${printExpr(bind.value)}; ` : '';
		return [`    if (${printExpr(when)} !== undefined) { ${held}${statement} }`];
	});
}

function printBody(method: MethodPlan): string {
	if (method.kind === 'list') {
		if (!method.update) return `    return ${printExpr(method.expression)};`;
		// The array keeps its identity: whoever holds it sees the new contents.
		return [
			`    const __mappergenResult = ${printExpr(method.expression)};`,
			'    target.length = 0;',
			'    for (const __mappergenItem of __mappergenResult) target.push(__mappergenItem);',
		].join('\n');
	}
	if (method.kind === 'switch') {
		const cases = method.cases.map(
			({ value, expression }) => `      case ${value}: return ${printExpr(expression)};`,
		);
		return `    switch (source[${JSON.stringify(method.discriminant)}]) {\n${cases.join('\n')}\n    }`;
	}
	if (method.kind === 'values') {
		const entries = method.entries.map(([from, to]) => `${from}: ${to}`).join(', ');
		return `    return ({ ${entries} } as const)[source];`;
	}

	// A method result that decides whether the field appears is computed once.
	const bindings = bindingsOf([...(method.args ?? []), ...method.fields.filter((f) => !f.when)]);

	if (method.update) return bindings + printUpdates(method.fields, 'target').join('\n');

	if (method.construct) {
		const assignments = method.fields.map(({ target, expression, guard }) => {
			const assignment = `target[${JSON.stringify(target)}] = ${printExpr(expression)};`;
			return guard ? `    if (${printGuard(guard)}) { ${assignment} }` : `    ${assignment}`;
		});
		const args = (method.args ?? []).map(printArgument).join(', ');
		return `${bindings}    const target = new ${method.construct}(${args});\n${assignments.join('\n')}\n    return target;`;
	}

	const properties = method.fields.map(printProperty);
	return `${bindings}    return {\n${properties.join('\n')}\n    };`;
}

/** Apply a file's plan to a copy of its source; the handwritten file stays untouched. */
export function emitFile(plan: FilePlan): GeneratedMapper {
	const edits: SourceEdit[] = [];
	helpersUsed = new Set();
	for (const mapper of plan.mappers) {
		for (const method of mapper.methods) {
			edits.push({
				start: method.start,
				end: method.end,
				text: `${method.declaration} {\n${printBody(method)}\n  }`,
			});
		}
		edits.push({
			start: mapper.end,
			end: mapper.end,
			text: `\nObject.defineProperty(${mapper.name}, Symbol.for('mappergen/generated'), { value: true });\n`,
		});
	}

	if (helpersUsed.size) {
		const declarations = [...helpersUsed].map((helper) => HELPERS[helper]).join('\n');
		edits.push({ start: plan.text.length, end: plan.text.length, text: `\n${declarations}\n` });
	}

	for (const { alias, specifier, binding } of plan.imports) {
		const clause =
			binding.kind === 'named'
				? `{ ${binding.exported} as ${alias} }`
				: binding.kind === 'default'
					? alias
					: `* as ${alias}`;
		edits.push({ start: 0, end: 0, text: `import ${clause} from ${JSON.stringify(specifier)};\n` });
	}

	const content = new MagicString(plan.text);
	for (const edit of edits.sort((a, b) => b.start - a.start)) {
		if (edit.start === edit.end) content.appendLeft(edit.start, edit.text);
		else content.overwrite(edit.start, edit.end, edit.text);
	}

	const file = resolve(plan.fileName);
	return {
		code: content.toString(),
		map: content.generateMap({ source: file, includeContent: true, hires: true }),
	};
}
