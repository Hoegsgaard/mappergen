import type { Operand, Rule } from './model.js';

const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const PATH = String.raw`\.|${IDENTIFIER}(?:\.${IDENTIFIER})*`;
const METHOD = String.raw`${IDENTIFIER}(?:\.${IDENTIFIER})?`;
const ARGUMENTS = String.raw`(?:${PATH})(?:\s*,\s*(?:${PATH}))*`;
const LITERAL = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false|null`;
const OPERAND = String.raw`${LITERAL}|${PATH}`;
const MAP = new RegExp(
	String.raw`^(${OPERAND})\s*=\s*(?:(${METHOD})\s*\(\s*(${ARGUMENTS})?\s*\)|(${OPERAND}))$`,
);
const FIELD_PATH = String.raw`${IDENTIFIER}(?:\.${IDENTIFIER})*`;
const DEFAULT = new RegExp(String.raw`^(${FIELD_PATH})\s*=\s*(${LITERAL})$`);
const IGNORE = new RegExp(`^${FIELD_PATH}$`);
const INVERSE = new RegExp(`^${IDENTIFIER}$`);
const LITERAL_ONLY = new RegExp(`^(?:${LITERAL})$`);

export const MAP_SYNTAX =
	'Expected @map target = source, @map target = method(source), @map target = Mapper.method(source) or @map target = "constant", where \'.\' is the whole value and a method may take several sources, method(a, b), or none, method().';
export const DEFAULT_SYNTAX =
	'Expected @default target = "value", with a string, number, boolean or null.';
export const IGNORE_SYNTAX =
	'Expected @ignore target, or @ignore * for every target without a source that can do without one.';
export const INVERSE_SYNTAX = 'Expected @inverse method, naming a mapping method on this mapper.';
export const PATCH_SYNTAX = '@patch takes nothing after it.';

function path(text: string): string[] {
	return text === '.' ? [] : text.split('.');
}

/** A literal as JavaScript source: strings are normalized to double quotes. */
function literal(text: string): string {
	if (text.startsWith('"')) {
		try {
			return JSON.stringify(JSON.parse(text));
		} catch {
			throw new Error(
				`${text} is not a valid string: only JSON escapes such as \\n and \\" are allowed.`,
			);
		}
	}
	if (text.startsWith("'")) return JSON.stringify(text.slice(1, -1).replace(/\\(['\\])/g, '$1'));
	return text;
}

function operand(text: string): Operand {
	return LITERAL_ONLY.test(text)
		? { kind: 'literal', text: literal(text) }
		: { kind: 'path', path: path(text) };
}

/** Parse one rule tag without depending on the TypeScript compiler. */
export function parseRule(
	tagName: 'map' | 'default' | 'ignore' | 'inverse' | 'patch',
	comment: string,
): Rule {
	if (tagName === 'patch') {
		if (comment !== '') throw new Error(PATCH_SYNTAX);
		return { kind: 'patch' };
	}
	if (tagName === 'ignore') {
		if (comment === '*') return { kind: 'ignoreUnmapped' };
		if (!IGNORE.test(comment)) throw new Error(IGNORE_SYNTAX);
		return { kind: 'ignore', target: path(comment) };
	}
	if (tagName === 'inverse') {
		if (!INVERSE.test(comment)) throw new Error(INVERSE_SYNTAX);
		return { kind: 'inverse', method: comment };
	}
	if (tagName === 'default') {
		const match = DEFAULT.exec(comment);
		const [, target, value] = match ?? [];
		if (!target || !value) throw new Error(DEFAULT_SYNTAX);
		return { kind: 'default', target: path(target), value: literal(value) };
	}

	const match = MAP.exec(comment);
	const target = match?.[1];
	if (!match || !target) throw new Error(MAP_SYNTAX);
	const [, , method, argument, source] = match;
	const [first = '.', ...rest] = argument === undefined ? [] : argument.split(/\s*,\s*/);
	const rule: Rule = {
		kind: 'map',
		target: operand(target),
		source: method ? { kind: 'path', path: path(first) } : operand(source ?? ''),
	};
	if (method) {
		const [owner, name] = method.split('.');
		if (owner) rule.via = name ? { mapper: owner, method: name } : { method: owner };
		// `method()` takes nothing; `method(.)` takes the whole source.
		if (rest.length || argument === undefined) rule.arguments = rest.map(path);
	}
	return rule;
}
