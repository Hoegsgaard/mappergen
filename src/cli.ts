#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import ts from '@typescript/typescript6';

import { createGenerator } from './generate.js';

const args = process.argv.slice(2);
let project = 'tsconfig.json';
let emit = false;
let inspect: string | true | undefined;

try {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--validate') continue;
		if (arg === '--emit') emit = true;
		else if (arg === '--inspect') {
			const next = args[i + 1];
			inspect = next && !next.startsWith('--') ? args[++i]! : true;
		} else if (arg === '--project') {
			const value = args[++i];
			if (!value || value.startsWith('--')) throw new Error('Missing value for --project');
			project = value;
		} else if (arg === '--help') {
			console.log(
				'mappergen [--project tsconfig.json] [--validate | --emit | --inspect [dir]]\n' +
					'Validates mappings in memory. With --emit, writes the compiled mapper modules into the\n' +
					'outDir after tsc has run, in place of the ones tsc wrote; never touches source files.\n' +
					'With --inspect, prints the generated TypeScript to read, or writes it under dir, laid\n' +
					'out like the project; the build never reads it.',
			);
			process.exit(0);
		} else throw new Error(`Unknown argument: ${arg}`);
	}

	// Use the same generation and type checks as the build adapters.
	const generator = createGenerator(ts, resolve(project));
	const generated = generator.generate();
	const files = [...generated.keys()];
	console.log(`Validated ${files.length} mapper file(s).`);
	for (const file of files) console.log(file);
	if (inspect === true) {
		for (const [file, output] of generated) console.log(`\n// ===== ${file}\n${output.code}`);
	} else if (inspect) {
		const root = dirname(resolve(project));
		for (const [file, output] of generated) {
			const target = join(resolve(inspect), relative(root, file));
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, output.code);
			console.log(`Wrote ${target}`);
		}
	}
	if (emit) {
		const written = generator.emit();
		console.log(`Wrote ${written.length} file(s).`);
		for (const file of written) console.log(file);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
