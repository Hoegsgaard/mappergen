#!/usr/bin/env node
import { resolve } from 'node:path';

import ts from '@typescript/typescript6';

import { createGenerator } from './generate.js';

const args = process.argv.slice(2);
let project = 'tsconfig.json';
let emit = false;

try {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--validate') continue;
		if (arg === '--emit') emit = true;
		else if (arg === '--project') {
			const value = args[++i];
			if (!value || value.startsWith('--')) throw new Error('Missing value for --project');
			project = value;
		} else if (arg === '--help') {
			console.log(
				'mappergen [--project tsconfig.json] [--validate | --emit]\n' +
					'Validates mappings in memory. With --emit, writes the compiled mapper modules into the\n' +
					'outDir after tsc has run, in place of the ones tsc wrote; never touches source files.',
			);
			process.exit(0);
		} else throw new Error(`Unknown argument: ${arg}`);
	}

	// Use the same generation and type checks as the build adapters.
	const generator = createGenerator(ts, resolve(project));
	const files = [...generator.generate().keys()];
	console.log(`Validated ${files.length} mapper file(s).`);
	for (const file of files) console.log(file);
	if (emit) {
		const written = generator.emit();
		console.log(`Wrote ${written.length} file(s).`);
		for (const file of written) console.log(file);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
