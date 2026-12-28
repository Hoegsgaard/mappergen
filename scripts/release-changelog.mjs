// Turn the Unreleased section of a changelog into a dated version and write its release notes.
// Usage: node scripts/release-changelog.mjs <version> <notes file> [changelog]
import { readFileSync, writeFileSync } from 'node:fs';

const [version, notesFile, changelog = 'CHANGELOG.md'] = process.argv.slice(2);
const fail = (message) => {
	console.error(message);
	process.exit(1);
};
if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || !notesFile) {
	fail('Usage: node scripts/release-changelog.mjs <version> <notes file> [changelog]');
}

const source = readFileSync(changelog, 'utf8');
if (source.includes(`\n## ${version} (`)) fail(`${changelog} already describes ${version}.`);

const heading = /^## Unreleased$/m.exec(source);
const start = heading ? heading.index + heading[0].length : source.length;
const next = source.indexOf('\n## ', start);
const section = source.slice(start, next === -1 ? undefined : next).trim();
if (!/^- /m.test(section)) fail(`Describe the release under "## Unreleased" in ${changelog}.`);

const date = new Date().toISOString().slice(0, 10);
writeFileSync(changelog, source.replace(heading[0], `## ${version} (${date})`));
// GitHub renders a line break in release notes as one, so wrapped changes are joined.
writeFileSync(notesFile, `${section.replace(/\n {2}(?=\S)/g, ' ')}\n`);
