import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const older = '## 1.0.0 (2026-01-01)\n\n### Added\n\n- First.\n';

function release(t: TestContext, source: string, version = '1.1.0') {
	const dir = mkdtempSync(join(tmpdir(), 'mappergen-changelog-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const changelog = join(dir, 'CHANGELOG.md');
	const notes = join(dir, 'notes.md');
	writeFileSync(changelog, source);
	const { status, stderr } = spawnSync(
		process.execPath,
		[join(root, 'scripts/release-changelog.mjs'), version, notes, changelog],
		{ encoding: 'utf8' },
	);
	return { status, stderr, changelog: readFileSync(changelog, 'utf8'), notes };
}

test('a release dates the unreleased changes and writes them as notes', (t) => {
	// Arrange
	const source = `# Changelog\n\n## Unreleased\n\n### Fixed\n\n- \`@map\`: one\n  change.\n- Two.\n\n${older}`;

	// Act
	const result = release(t, source);

	// Assert
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.changelog, /^## 1\.1\.0 \(\d{4}-\d{2}-\d{2}\)$/m);
	assert.doesNotMatch(result.changelog, /Unreleased/);
	assert.ok(result.changelog.endsWith(older));
	assert.equal(readFileSync(result.notes, 'utf8'), '### Fixed\n\n- `@map`: one change.\n- Two.\n');
});

for (const [name, unreleased] of [
	['no unreleased section', ''],
	['an empty unreleased section', '## Unreleased\n\n'],
	['a section without changes', '## Unreleased\n\n### Added\n\n'],
] as const) {
	test(`a release with ${name} is refused`, (t) => {
		// Arrange
		const source = `# Changelog\n\n${unreleased}${older}`;

		// Act
		const result = release(t, source);

		// Assert
		assert.equal(result.status, 1);
		assert.match(result.stderr, /Describe the release under "## Unreleased"/);
		assert.equal(result.changelog, source);
	});
}

test('a version the changelog already describes is refused', (t) => {
	// Arrange
	const source = `# Changelog\n\n## Unreleased\n\n### Added\n\n- New.\n\n${older}`;

	// Act
	const result = release(t, source, '1.0.0');

	// Assert
	assert.equal(result.status, 1);
	assert.match(result.stderr, /already describes 1\.0\.0/);
	assert.equal(result.changelog, source);
});

test('the changelog has the current version newest and its sections in order', () => {
	// Arrange
	const order = ['Action required', 'Added', 'Changed', 'Fixed'];
	const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

	// Act
	const [, ...releases] = readFileSync(join(root, 'CHANGELOG.md'), 'utf8').split(/^## /m);
	const headings = releases.map((text) => text.split('\n', 1)[0]!);
	const versions = headings.filter((heading) => heading !== 'Unreleased');

	// Assert
	assert.ok(versions[0]?.startsWith(`${version} (`), `Expected ${version} first.`);
	assert.ok(headings.lastIndexOf('Unreleased') <= 0, 'Unreleased goes on top, once.');
	for (const heading of versions) assert.match(heading, /^\d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\)$/);
	for (const text of releases) {
		const sections = [...text.matchAll(/^### (.*)$/gm)].map((match) => match[1]!);
		assert.deepEqual(
			sections,
			order.filter((name) => sections.includes(name)),
			text.split('\n', 1)[0],
		);
	}
});
