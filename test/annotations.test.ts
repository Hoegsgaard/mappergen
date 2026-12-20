import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
	DEFAULT_SYNTAX,
	IGNORE_SYNTAX,
	INVERSE_SYNTAX,
	MAP_SYNTAX,
	PATCH_SYNTAX,
	parseRule,
} from '../dist/compiler/annotations.js';

/** A small deterministic generator, so a failing case can be rerun from its seed. */
function random(seed: number): () => number {
	let state = seed >>> 0 || 1;
	return () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) / 0x1_0000_0000;
	};
}

const ALPHABET = [...'ab_$1.=()"\'\\ *-@:,[]{}', 'true', 'false', 'null', 'Mapper.to', '  '];
const TAGS = ['map', 'default', 'ignore', 'inverse', 'patch'] as const;
const SYNTAX = [MAP_SYNTAX, DEFAULT_SYNTAX, IGNORE_SYNTAX, INVERSE_SYNTAX, PATCH_SYNTAX];

test('the rule parser returns a rule or one of its own syntax errors for any input', () => {
	// Arrange
	const seed = Number(process.env['MAPPERGEN_FUZZ_SEED'] ?? 20261220);
	const cases = Number(process.env['MAPPERGEN_FUZZ_CASES'] ?? 20000);
	const next = random(seed);
	const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
	let parsed = 0;

	// Act & Assert
	for (let i = 0; i < cases; i++) {
		const length = Math.floor(next() * 12);
		const text = Array.from({ length }, () => pick(ALPHABET)).join('');
		const tag = pick(TAGS);
		try {
			const rule = parseRule(tag, text);
			assert.ok(typeof rule.kind === 'string', `no kind for ${tag} ${text}`);
			parsed++;
		} catch (error) {
			assert.ok(error instanceof Error, `non-Error thrown for ${tag} ${JSON.stringify(text)}`);
			assert.ok(
				SYNTAX.includes(error.message) || error.message.endsWith('are allowed.'),
				`seed ${seed}, case ${i}: ${tag} ${JSON.stringify(text)} threw ${error.message}`,
			);
		}
	}
	assert.ok(parsed > 0);
});

test('a string with an escape JSON does not know is a syntax error, not a crash', () => {
	// Act & Assert
	assert.throws(
		() => parseRule('map', 'x = "\\q"'),
		/"\\q" is not a valid string: only JSON escapes/,
	);
	assert.throws(() => parseRule('default', 'x = "\\u12"'), /is not a valid string/);
	assert.deepEqual(parseRule('map', 'x = "a\\nb"'), {
		kind: 'map',
		target: { kind: 'path', path: ['x'] },
		source: { kind: 'literal', text: '"a\\nb"' },
	});
});

test('a very long rule is parsed in linear time', () => {
	// Arrange: the shapes a backtracking engine would struggle with.
	const long = 'a'.repeat(50_000);
	const inputs = [
		`${long} = ${long}`,
		`${long}=${'='.repeat(1000)}${long}`,
		`x = method(${long}`,
		`x = "${long}`,
		`${'a.'.repeat(20_000)}a = b`,
		`${' '.repeat(50_000)}=`,
	];

	// Act
	const start = process.hrtime.bigint();
	for (const input of inputs)
		for (const tag of TAGS) {
			try {
				parseRule(tag, input);
			} catch {
				// Only the time matters here.
			}
		}
	const elapsed = Number(process.hrtime.bigint() - start) / 1e6;

	// Assert
	assert.ok(elapsed < 2000, `parsing took ${elapsed.toFixed(0)} ms`);
});
