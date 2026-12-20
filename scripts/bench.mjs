// Time the generated mapper against a handwritten one over the same shapes.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from '@typescript/typescript6';
import { generate } from 'mappergen/compiler';

const dir = mkdtempSync(join(tmpdir(), 'mappergen-bench-'));
try {
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({ type: 'module', dependencies: { mappergen: '*' } }),
	);
	writeFileSync(
		join(dir, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: {
				strict: true,
				target: 'ES2022',
				module: 'NodeNext',
				moduleResolution: 'NodeNext',
				types: [],
				paths: { mappergen: [new URL('../dist/runtime.d.ts', import.meta.url).pathname] },
			},
			include: ['*.ts'],
		}),
	);
	writeFileSync(
		join(dir, 'Mapper.ts'),
		`import { getMapper } from 'mappergen';
export interface UserRow { id: string; email: string; passwordHash: string }
export interface UserDto { id: string; email: string }
export interface SensorRow {
  id: string; sensorName: string; reading: string; description: string | null;
  owner: UserRow; tags: string[]; observers: UserRow[]; installedAt: Date; internalNote: string;
}
export interface SensorDto {
  id: string; name: string; reading: number; description?: string;
  owner: UserDto; tags: string[]; observers: UserDto[]; installedAt: string;
}
/** @mapper */
export abstract class Mapper {
  /**
   * @map name = sensorName
   * @map reading = toNumber(reading)
   */
  abstract toDto(source: SensorRow): SensorDto;
  abstract toUser(source: UserRow): UserDto;
  toNumber(value: string): number { return Number(value); }
  toIso(value: Date): string { return value.toISOString(); }
}
export const mapper = getMapper(Mapper);
`,
	);
	const [code] = generate(ts, join(dir, 'tsconfig.json')).values();
	const js = ts
		.transpileModule(code, {
			compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
		})
		.outputText.replace(
			"from 'mappergen'",
			`from ${JSON.stringify(new URL('../dist/runtime.js', import.meta.url).href)}`,
		);
	writeFileSync(join(dir, 'Mapper.mjs'), js);
	const { mapper } = await import(pathToFileURL(join(dir, 'Mapper.mjs')).href);

	const toUser = (user) => ({ id: user.id, email: user.email });
	const handwritten = (source) => ({
		id: source.id,
		name: source.sensorName,
		reading: Number(source.reading),
		...(source.description != null ? { description: source.description } : {}),
		owner: toUser(source.owner),
		tags: [...source.tags],
		observers: source.observers.map(toUser),
		installedAt: source.installedAt.toISOString(),
	});

	const user = { id: 'u1', email: 'ada@example.com', passwordHash: 'x' };
	const row = {
		id: 's1',
		sensorName: 'Outdoor',
		reading: '21.5',
		description: null,
		owner: user,
		tags: ['a', 'b', 'c'],
		observers: [user, user],
		installedAt: new Date(0),
		internalNote: 'n',
	};

	const time = (label, fn) => {
		const iterations = 1_000_000;
		let sink = 0;
		for (let i = 0; i < 100_000; i++) sink += fn(row).tags.length;
		const rounds = [];
		for (let round = 0; round < 7; round++) {
			const start = process.hrtime.bigint();
			for (let i = 0; i < iterations; i++) sink += fn(row).tags.length;
			rounds.push(Number(process.hrtime.bigint() - start) / iterations);
		}
		rounds.sort((a, b) => a - b);
		const median = rounds[Math.floor(rounds.length / 2)];
		console.log(
			`${label.padEnd(12)} ${median.toFixed(0).padStart(5)} ns/op  (${sink ? '' : ''}median of ${rounds.length} rounds, ${iterations.toLocaleString('en')} each)`,
		);
		return median;
	};
	console.log(`Node ${process.version}, ${process.arch}`);
	const generated = time('generated', (source) => mapper.toDto(source));
	const manual = time('handwritten', handwritten);
	console.log(`ratio ${(generated / manual).toFixed(2)}x`);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
