import type { Rule } from './model.js';

const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const PATH = String.raw`\.|${IDENTIFIER}(?:\.${IDENTIFIER})*`;
const METHOD = String.raw`${IDENTIFIER}(?:\.${IDENTIFIER})?`;
const MAP = new RegExp(
	String.raw`^(${PATH})\s*=\s*(?:(${METHOD})\s*\(\s*(${PATH})\s*\)|(${PATH}))$`,
);
const IGNORE = new RegExp(`^${IDENTIFIER}$`);

export const MAP_SYNTAX =
	"Expected @map target = source, @map target = method(source) or @map target = Mapper.method(source), where '.' is the whole value.";
export const IGNORE_SYNTAX = 'Expected @ignore target.';

function path(text: string): string[] {
	return text === '.' ? [] : text.split('.');
}

/** Parse one rule tag without depending on the TypeScript compiler. */
export function parseRule(tagName: 'map' | 'ignore', comment: string): Rule {
	if (tagName === 'ignore') {
		if (!IGNORE.test(comment)) throw new Error(IGNORE_SYNTAX);
		return { kind: 'ignore', target: [comment] };
	}

	const match = MAP.exec(comment);
	const target = match?.[1];
	if (!match || !target) throw new Error(MAP_SYNTAX);
	const [, , method, argument, source] = match;
	const rule: Rule = { kind: 'map', target: path(target), source: path(argument ?? source ?? '') };
	if (method) {
		const [first, second] = method.split('.');
		if (first) rule.via = second ? { mapper: first, method: second } : { method: first };
	}
	return rule;
}
