import type { Operand, Rule } from './model.js';

const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const PATH = String.raw`\.|${IDENTIFIER}(?:\.${IDENTIFIER})*`;
const METHOD = String.raw`${IDENTIFIER}(?:\.${IDENTIFIER})?`;
const LITERAL = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false|null`;
const OPERAND = String.raw`${LITERAL}|${PATH}`;
const MAP = new RegExp(
	String.raw`^(${OPERAND})\s*=\s*(?:(${METHOD})\s*\(\s*(${PATH})\s*\)|(${OPERAND}))$`,
);
const DEFAULT = new RegExp(String.raw`^(${IDENTIFIER})\s*=\s*(${LITERAL})$`);
const IGNORE = new RegExp(`^${IDENTIFIER}$`);
const LITERAL_ONLY = new RegExp(`^(?:${LITERAL})$`);

export const MAP_SYNTAX =
	'Expected @map target = source, @map target = method(source), @map target = Mapper.method(source) or @map target = "constant", where \'.\' is the whole value.';
export const DEFAULT_SYNTAX =
	'Expected @default target = "value", with a string, number, boolean or null.';
export const IGNORE_SYNTAX = 'Expected @ignore target.';

function path(text: string): string[] {
	return text === '.' ? [] : text.split('.');
}

/** A literal as JavaScript source: strings are normalized to double quotes. */
function literal(text: string): string {
	if (text.startsWith('"')) return JSON.stringify(JSON.parse(text));
	if (text.startsWith("'")) return JSON.stringify(text.slice(1, -1).replace(/\\(['\\])/g, '$1'));
	return text;
}

function operand(text: string): Operand {
	return LITERAL_ONLY.test(text)
		? { kind: 'literal', text: literal(text) }
		: { kind: 'path', path: path(text) };
}

/** Parse one rule tag without depending on the TypeScript compiler. */
export function parseRule(tagName: 'map' | 'default' | 'ignore', comment: string): Rule {
	if (tagName === 'ignore') {
		if (!IGNORE.test(comment)) throw new Error(IGNORE_SYNTAX);
		return { kind: 'ignore', target: [comment] };
	}
	if (tagName === 'default') {
		const match = DEFAULT.exec(comment);
		const [, target, value] = match ?? [];
		if (!target || !value) throw new Error(DEFAULT_SYNTAX);
		return { kind: 'default', target: [target], value: literal(value) };
	}

	const match = MAP.exec(comment);
	const target = match?.[1];
	if (!match || !target) throw new Error(MAP_SYNTAX);
	const [, , method, argument, source] = match;
	const rule: Rule = {
		kind: 'map',
		target: operand(target),
		source: method ? { kind: 'path', path: path(argument ?? '') } : operand(source ?? ''),
	};
	if (method) {
		const [first, second] = method.split('.');
		if (first) rule.via = second ? { mapper: first, method: second } : { method: first };
	}
	return rule;
}
