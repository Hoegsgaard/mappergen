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

const KEY = '__mappergenKey';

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
	switch (of) {
		case 'array':
			return `${argument}.map((${item}) => ${body})`;
		case 'set':
			return `new Set(Array.from(${argument}, (${item}) => ${body}))`;
		case 'map':
			return `new Map(Array.from(${argument}, ([${KEY}, ${item}]) => [${KEY}, ${body}]))`;
		case 'record':
			return `Object.fromEntries(Object.entries(${argument}).map(([${KEY}, ${item}]) => [${KEY}, ${body}]))`;
	}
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
			return `${expr.callee}(${printExpr(expr.argument)})`;
		case 'copy':
			return printCopy(expr.of, printExpr(expr.argument));
		case 'map':
			return printMap(expr.of, printExpr(expr.argument), expr.item, printExpr(expr.body));
		case 'index':
			return `${printExpr(expr.from)}[${expr.index}]`;
		case 'tuple':
			return `[${expr.elements.map(printExpr).join(', ')}]`;
		case 'coalesce':
			return `${printExpr(expr.argument)} ?? ${expr.fallback}`;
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

function printBody(method: MethodPlan): string {
	if (method.kind === 'list') return `    return ${printExpr(method.expression)};`;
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
	const bindings = method.fields
		.filter((field) => field.bind)
		.map((field) => `    const ${field.bind!.name} = ${printExpr(field.bind!.value)};\n`)
		.join('');

	if (method.update) {
		// The target ends up as a fresh mapping would leave it: a field a fresh mapping omits is removed.
		const assignments = method.fields.map(({ target, expression, guard }) => {
			const key = JSON.stringify(target);
			const assignment = `target[${key}] = ${printExpr(expression)};`;
			return guard
				? `    if (${printGuard(guard)}) { ${assignment} } else { delete target[${key}]; }`
				: `    ${assignment}`;
		});
		return bindings + assignments.join('\n');
	}

	if (method.construct) {
		const assignments = method.fields.map(({ target, expression, guard }) => {
			const assignment = `target[${JSON.stringify(target)}] = ${printExpr(expression)};`;
			return guard ? `    if (${printGuard(guard)}) { ${assignment} }` : `    ${assignment}`;
		});
		const args = (method.args ?? []).map(printArgument).join(', ');
		return `${bindings}    const target = new ${method.construct}(${args});\n${assignments.join('\n')}\n    return target;`;
	}

	const properties = method.fields.map(({ target, expression, guard }) =>
		guard
			? `      ...(${printGuard(guard)} ? { ${JSON.stringify(target)}: ${printExpr(expression)} } : {}),`
			: `      ${JSON.stringify(target)}: ${printExpr(expression)},`,
	);
	return `${bindings}    return {\n${properties.join('\n')}\n    };`;
}

/** Apply a file's plan to a copy of its source; the handwritten file stays untouched. */
export function emitFile(plan: FilePlan): GeneratedMapper {
	const edits: SourceEdit[] = [];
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
