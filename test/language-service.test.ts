import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import ts from '@typescript/typescript6';

import { fixture } from './helpers/fixture.js';

const require = createRequire(import.meta.url);
const init = require('mappergen/language-service') as (modules: { typescript: typeof ts }) => {
	create(info: ts.server.PluginCreateInfo): ts.LanguageService;
};

const MODELS = `export interface Address { street: string; city: string }
export interface SensorRow { id: string; sensorName: string; address: Address; secret: string }
export interface SensorDto { id: string; name: string; city: string; note?: string }
export interface Viewer { id: string; role: string }`;

/** The plugin over a language service for a fixture project, as tsserver would set it up. */
function editor(t: TestContext, mapper: string, models = MODELS) {
	const f = fixture(t, mapper);
	const modelsFile = join(f.dir, 'models.ts');
	writeFileSync(modelsFile, models);
	const config = ts.parseJsonConfigFileContent(
		ts.readConfigFile(f.project, ts.sys.readFile).config,
		ts.sys,
		f.dir,
	);
	let version = 0;
	const host: ts.LanguageServiceHost = {
		getCompilationSettings: () => config.options,
		getScriptFileNames: () => config.fileNames,
		getScriptVersion: () => String(version),
		getScriptSnapshot: (file) =>
			ts.sys.fileExists(file)
				? ts.ScriptSnapshot.fromString(readFileSync(file, 'utf8'))
				: undefined,
		getCurrentDirectory: () => f.dir,
		getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		readDirectory: ts.sys.readDirectory,
		directoryExists: ts.sys.directoryExists,
		getDirectories: ts.sys.getDirectories,
	};
	const service = ts.createLanguageService(host, ts.createDocumentRegistry());
	const logged: string[] = [];
	const plugin = init({ typescript: ts }).create({
		languageService: service,
		languageServiceHost: host,
		serverHost: ts.sys as unknown as ts.server.ServerHost,
		project: {
			projectService: { logger: { info: (message: string) => logged.push(message) } },
		} as unknown as ts.server.Project,
		config: {},
	});
	const text = () => readFileSync(f.source, 'utf8');
	return {
		...f,
		// TypeScript reports file names with forward slashes, on Windows too.
		source: f.source.replaceAll('\\', '/'),
		modelsFile: modelsFile.replaceAll('\\', '/'),
		plugin,
		logged,
		edit(next: string) {
			writeFileSync(f.source, next);
			version++;
		},
		/** The offset just after `marker` in the mapper file. */
		after: (marker: string) => {
			const index = text().indexOf(marker);
			assert.ok(index >= 0, `marker ${JSON.stringify(marker)} not found`);
			return index + marker.length;
		},
		textAt: (span: ts.TextSpan, file = f.source) =>
			readFileSync(file, 'utf8').slice(span.start, span.start + span.length),
	};
}

const MAPPER = `import type { SensorRow, SensorDto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = sensorName
   * @map city = address.city
   * @ignore note
   */
  abstract toDto(source: SensorRow): SensorDto;
}`;

test('reports mapping errors as editor diagnostics at the rule, without a build', (t) => {
	// Arrange
	const e = editor(t, MAPPER.replace('@map name = sensorName', '@map name = sensorNAME'));

	// Act
	const diagnostics = e.plugin.getSemanticDiagnostics(e.source);

	// Assert
	const [own, ...rest] = diagnostics.filter((d) => d.source === 'mappergen');
	assert.ok(own);
	assert.equal(rest.length, 0);
	assert.equal(own.category, ts.DiagnosticCategory.Error);
	assert.match(String(own.messageText), /Source path 'sensorNAME' is missing/);
	assert.equal(e.textAt({ start: own.start!, length: own.length! }), '@map name = sensorNAME');
	assert.equal(e.plugin.getSemanticDiagnostics(e.modelsFile).length, 0);
});

test('a valid mapper has no plugin diagnostics, and an edit is picked up', (t) => {
	// Arrange
	const e = editor(t, MAPPER);

	// Act & Assert
	assert.equal(e.plugin.getSemanticDiagnostics(e.source).length, 0);
	e.edit(MAPPER.replace('@ignore note', '@ignore nothing'));
	assert.match(
		String(e.plugin.getSemanticDiagnostics(e.source)[0]?.messageText),
		/Unknown target field 'nothing'/,
	);
});

for (const { name, written, expected, absent } of [
	{
		name: 'target fields after @map',
		written: '@map ',
		expected: ['name', 'city', 'note'],
		absent: ['sensorName', 'toDto'],
	},
	{
		name: 'the wildcard and target fields after @ignore',
		written: '@ignore ',
		expected: ['*', 'note'],
		absent: ['sensorName'],
	},
	{
		name: 'source fields, methods and other mappers after =',
		written: '@map name = ',
		expected: ['sensorName', 'address', 'toUpper', 'Other'],
		absent: ['toDto', 'name'],
	},
	{
		name: 'nested source fields after a dot',
		written: '@map city = address.',
		expected: ['street', 'city'],
		absent: ['sensorName'],
	},
	{
		name: 'source fields inside a method call',
		written: '@map name = toUpper(',
		expected: ['sensorName', 'address'],
		absent: ['toUpper'],
	},
	{
		name: "another mapper's mapping methods after its name",
		written: '@map city = Other.',
		expected: ['toCity'],
		absent: ['sensorName', 'helper'],
	},
	{
		name: 'sibling mapping methods after @inverse, never the method itself',
		written: '@inverse ',
		expected: ['fromDto'],
		absent: ['toUpper', 'toDto'],
	},
] as const) {
	test(`completes ${name}`, (t) => {
		// Arrange
		const e = editor(
			t,
			`import type { SensorRow, SensorDto, Address } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * ${written}
   */
  abstract toDto(source: SensorRow): SensorDto;
  abstract fromDto(source: SensorDto): SensorRow;
  toUpper(value: string): string { return value.toUpperCase(); }
}
/** @mapper */
export abstract class Other {
  abstract toCity(source: Address): string;
  helper(value: string): string { return value; }
}`,
		);

		// Act
		const completions = e.plugin.getCompletionsAtPosition(e.source, e.after(written), undefined);

		// Assert
		const names = completions?.entries.map((entry) => entry.name) ?? [];
		for (const name of expected) assert.ok(names.includes(name), `${name} in ${names}`);
		for (const name of absent) assert.ok(!names.includes(name), `${name} not in ${names}`);
	});
}

test('completes the parameters and their fields of a method with several sources', (t) => {
	// Arrange
	const e = editor(
		t,
		`import type { SensorRow, SensorDto, Viewer } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map id = row.id
   * @map city = viewer.
   */
  abstract toDto(row: SensorRow, viewer: Viewer): SensorDto;
}`,
	);

	// Act
	const top = e.plugin.getCompletionsAtPosition(e.source, e.after('@map id = '), undefined);
	const nested = e.plugin.getCompletionsAtPosition(e.source, e.after('viewer.'), undefined);

	// Assert
	const topNames = top?.entries.map((entry) => entry.name) ?? [];
	assert.ok(topNames.includes('row') && topNames.includes('viewer') && topNames.includes('role'));
	assert.deepEqual(
		nested?.entries.map((entry) => entry.name),
		['id', 'role'],
	);
});

test('renaming a source property renames it inside the rules that use it', (t) => {
	// Arrange
	const e = editor(t, MAPPER);
	const models = readFileSync(e.modelsFile, 'utf8');
	const position = models.indexOf('sensorName') + 1;

	// Act
	const locations = e.plugin.findRenameLocations(e.modelsFile, position, false, false, {});

	// Assert
	const inRules = (locations ?? []).filter((location) => location.fileName === e.source);
	assert.equal(inRules.length, 1);
	assert.equal(e.textAt(inRules[0]!.textSpan), 'sensorName');
	assert.ok((locations ?? []).some((location) => location.fileName === e.modelsFile));
});

test('renaming a nested source property and a target property reaches the rules too', (t) => {
	// Arrange
	const e = editor(t, MAPPER);
	const models = readFileSync(e.modelsFile, 'utf8');

	// Act
	const city = e.plugin.findRenameLocations(
		e.modelsFile,
		models.indexOf('city: string') + 1,
		false,
		false,
		{},
	);
	const note = e.plugin.findRenameLocations(
		e.modelsFile,
		models.indexOf('note?: string') + 1,
		false,
		false,
		{},
	);

	// Assert
	const cityRules = (city ?? [])
		.filter((l) => l.fileName === e.source)
		.map((l) => e.textAt(l.textSpan));
	assert.deepEqual(cityRules, ['city']);
	const noteRules = (note ?? [])
		.filter((l) => l.fileName === e.source)
		.map((l) => e.textAt(l.textSpan));
	assert.deepEqual(noteRules, ['note']);
});

test('a rename started inside a rule renames the property and every rule naming it', (t) => {
	// Arrange
	const e = editor(t, MAPPER);
	const position = e.after('@map name = sensor');

	// Act
	const info = e.plugin.getRenameInfo(e.source, position, {});
	const locations = e.plugin.findRenameLocations(e.source, position, false, false, {});

	// Assert
	assert.ok(info.canRename);
	assert.equal(info.canRename && info.displayName, 'sensorName');
	assert.ok((locations ?? []).some((location) => location.fileName === e.modelsFile));
	assert.ok((locations ?? []).some((location) => location.fileName === e.source));
	assert.equal(
		e.plugin.getRenameInfo(e.source, e.after('@map name = sensorName'), {}).canRename,
		true,
	);
	assert.equal(e.plugin.getRenameInfo(e.source, e.after('@map nam'), {}).canRename, true);
});

test('the plugin leaves files without mappers alone and logs nothing for them', (t) => {
	// Arrange
	const e = editor(t, MAPPER);

	// Act
	const completions = e.plugin.getCompletionsAtPosition(e.modelsFile, 5, undefined);

	// Assert
	assert.ok(
		!completions?.entries.some((entry) => entry.name === 'sensorName' && entry.sortText === '0'),
	);
	assert.deepEqual(e.logged, []);
});

test('completes and renames inside a nested target path', (t) => {
	// Arrange
	const e = editor(
		t,
		`import type { SensorRow, SensorDto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map address.city = city
   * @map address.
   * @map sensorName = name
   * @map secret = "x"
   */
  abstract toRow(source: SensorDto): SensorRow;
}`,
	);
	const models = readFileSync(e.modelsFile, 'utf8');
	const position = models.indexOf('city') + 1;

	// Act
	const completions = e.plugin.getCompletionsAtPosition(
		e.source,
		e.after('@map address.'),
		undefined,
	);
	const locations = e.plugin.findRenameLocations(e.modelsFile, position, false, false, {});

	// Assert
	assert.deepEqual(
		completions?.entries.map((entry) => entry.name),
		['street', 'city'],
	);
	const inRules = (locations ?? []).filter((location) => location.fileName === e.source);
	assert.equal(inRules.length, 1);
	assert.equal(e.textAt(inRules[0]!.textSpan), 'city');
	assert.equal(e.textAt({ start: inRules[0]!.textSpan.start - 8, length: 8 }), 'address.');
});

test('a very long rule line is analyzed and completed without a noticeable pause', (t) => {
	// Arrange
	const long = 'a'.repeat(20_000);
	const e = editor(
		t,
		`import type { SensorRow, SensorDto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = ${long}
   * @map city = address.
   */
  abstract toDto(source: SensorRow): SensorDto;
}`,
	);

	// Act
	const start = process.hrtime.bigint();
	const diagnostics = e.plugin.getSemanticDiagnostics(e.source);
	const completions = e.plugin.getCompletionsAtPosition(e.source, e.after('address.'), undefined);
	const elapsed = Number(process.hrtime.bigint() - start) / 1e6;

	// Assert
	assert.ok(diagnostics.length > 0);
	assert.ok(completions?.entries.some((entry) => entry.name === 'city'));
	assert.ok(elapsed < 3000, `took ${elapsed.toFixed(0)} ms`);
});

test('a rule on the mapper completes the fields of every method and is renamed with its property', (t) => {
	// Arrange
	const e = editor(
		t,
		`import type { SensorRow, SensorDto, Address, Viewer } from './models.js';
/**
 * @mapper
 * @map city = address.city
 * @map name = 
 */
export abstract class Mapper {
  abstract toDto(source: SensorRow): SensorDto;
  abstract toViewer(source: Address): Viewer;
}`,
	);
	const models = readFileSync(e.modelsFile, 'utf8');

	// Act
	const completions = e.plugin.getCompletionsAtPosition(
		e.source,
		e.after('@map name = '),
		undefined,
	);
	const locations = e.plugin.findRenameLocations(
		e.modelsFile,
		models.indexOf('city: string') + 1,
		false,
		false,
		{},
	);

	// Assert
	const names = completions?.entries.map((entry) => entry.name) ?? [];
	for (const name of ['sensorName', 'address', 'street', 'city'])
		assert.ok(names.includes(name), `${name} in ${names}`);
	const inRules = (locations ?? []).filter((location) => location.fileName === e.source);
	assert.deepEqual(
		inRules.map((location) => e.textAt(location.textSpan)),
		['city'],
	);
});

test("a method's arguments complete and rename each as a source path of its own", (t) => {
	// Arrange
	const e = editor(
		t,
		`import type { SensorRow, SensorDto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = join(sensorName, address.city)
   * @map city = join(id, address.
   */
  abstract toDto(source: SensorRow): SensorDto;
  protected join(left: string, right: string): string { return left + right; }
}`,
	);
	const models = readFileSync(e.modelsFile, 'utf8');

	// Act
	const completions = e.plugin.getCompletionsAtPosition(
		e.source,
		e.after('join(id, address.'),
		undefined,
	);
	const locations = e.plugin.findRenameLocations(
		e.modelsFile,
		models.indexOf('city: string') + 1,
		false,
		false,
		{},
	);

	// Assert
	assert.deepEqual(completions?.entries.map((entry) => entry.name).sort(), ['city', 'street']);
	const inRules = (locations ?? []).filter((location) => location.fileName === e.source);
	assert.deepEqual(
		inRules.map((location) => e.textAt(location.textSpan)),
		['city'],
	);
});

/** The file as the editor would have it after applying one fix. */
function applied(text: string, fix: ts.CodeFixAction): string {
	const changes = [...fix.changes[0]!.textChanges].sort((a, b) => b.span.start - a.span.start);
	for (const change of changes)
		text =
			text.slice(0, change.span.start) +
			change.newText +
			text.slice(change.span.start + change.span.length);
	return text;
}

const FIX_MODELS = `export interface Row { id: string; when: Date; name: string }
export interface Dto { id: string; when: string; name: string; label?: string }`;

for (const { name, mapper, fixName, expected } of [
	{
		name: 'ignores an unmapped target, writing the comment when the method has none',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id' | 'label'>;
}`,
		fixName: 'mappergenIgnore',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /** @ignore label */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'label'>;
}`,
	},
	{
		name: 'ignores an unmapped target, opening a one-line comment up',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /** @map when = toText(when) */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'when' | 'label'>;
  protected toText(value: Date): string { return value.toISOString(); }
}`,
		fixName: 'mappergenIgnore',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map when = toText(when)
   * @ignore label
   */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'when' | 'label'>;
  protected toText(value: Date): string { return value.toISOString(); }
}`,
	},
	{
		name: 'removes a rule without effect, and the comment when it was alone',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /** @map name = name */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'name'>;
}`,
		fixName: 'mappergenRemoveRule',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id' | 'name'>;
}`,
	},
	{
		name: 'removes a rule without effect from a comment with others',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = name
   * @ignore label
   */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'name' | 'label'>;
}`,
		fixName: 'mappergenRemoveRule',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  /**
   * @ignore label
   */
  abstract toDto(source: Row): Pick<Dto, 'id' | 'name' | 'label'>;
}`,
	},
	{
		name: 'adds the converter the error suggests',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id' | 'when'>;
}`,
		fixName: 'mappergenAddConverter',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id' | 'when'>;

  protected dateToString(value: Date): string {
    throw new Error('Not implemented');
  }
}`,
	},
	{
		name: 'removes a converter nothing uses',
		mapper: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id'>;

  protected unused(value: Date): string { return value.toISOString(); }
}`,
		fixName: 'mappergenRemoveConverter',
		expected: `import type { Row, Dto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: Row): Pick<Dto, 'id'>;
}`,
	},
]) {
	test(`quick fix ${name}`, (t) => {
		// Arrange
		const e = editor(t, mapper, FIX_MODELS);
		const diagnostics = e.plugin
			.getSemanticDiagnostics(e.source)
			.filter((diagnostic) => diagnostic.source === 'mappergen');
		assert.ok(diagnostics.length, 'an error to fix');

		// Act
		const fixes = diagnostics.flatMap((diagnostic) =>
			e.plugin.getCodeFixesAtPosition(
				e.source,
				diagnostic.start!,
				diagnostic.start! + diagnostic.length!,
				[70001],
				{},
				{},
			),
		);
		const fix = fixes.find((candidate) => candidate.fixName === fixName);

		// Assert
		assert.ok(fix, `${fixName} among ${fixes.map((candidate) => candidate.fixName)}`);
		assert.equal(applied(readFileSync(e.source, 'utf8'), fix), expected);
	});
}

test('the plugin lists its error code as fixable', (t) => {
	// Arrange
	const e = editor(
		t,
		`import type { SensorRow, SensorDto } from './models.js';
/** @mapper */
export abstract class Mapper {
  abstract toDto(source: SensorRow): SensorDto;
}`,
	);

	// Act & Assert
	assert.ok(e.plugin.getSupportedCodeFixes(e.source).includes('70001'));
});
