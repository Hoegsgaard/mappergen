import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from '@typescript/typescript6';
import { createUnplugin, type UnpluginBuildContext, type UnpluginInstance } from 'unplugin';
import type { ViteDevServer } from 'vite';

import type { GeneratedMapper } from './compiler/model.js';
import { createGenerator, type Generator } from './generate.js';
import type { MapperGenOptions } from './options.js';

const SOURCE_FILE = /\.[cm]?tsx?$/;

/** The build plugin behind every bundler entry: generate in memory, serve in place of the mapper file. */
export const plugin: UnpluginInstance<MapperGenOptions | undefined, false> = createUnplugin(
	(options = {}, meta) => {
		const project = options.project ?? 'tsconfig.json';
		let configPath = resolve(project);
		let generator: Generator | undefined;
		let compiled = new Map<string, GeneratedMapper>();
		let watched = new Set<string>();
		let dirty = true;
		let server: ViteDevServer | undefined;
		let unsubscribe: (() => void) | undefined;
		const served = new Set<string>();

		const cleanId = (id: string): string => {
			const path = resolve(id.split('?')[0] ?? id);
			try {
				return realpathSync.native(path).split('\\').join('/');
			} catch {
				// A file that does not exist yet keeps its resolved path; watchers report it on creation.
				return path.split('\\').join('/');
			}
		};

		const isSource = (id: string): boolean =>
			SOURCE_FILE.test(id) && !id.includes('/node_modules/');
		const isDependency = (id: string): boolean => id === cleanId(configPath) || watched.has(id);

		/** Whether a change to this file can change generated code. */
		const relevant = (file: string, event: 'create' | 'update' | 'delete'): boolean => {
			const id = cleanId(file);
			// A new or removed source file may hold a mapper; an edit matters only in a file that was read.
			return event === 'update' ? isDependency(id) : isSource(id) || isDependency(id);
		};

		const invalidate = (file: string, event: 'create' | 'update' | 'delete'): void => {
			if (!relevant(file, event)) return;
			dirty = true;
			// Include all mapper modules: an imported model can change an automatically mapped field.
			const graph = server?.moduleGraph;
			if (!graph) return;
			for (const id of served) {
				for (const module of graph.getModulesByFile(id) ?? []) graph.invalidateModule(module);
			}
		};

		const compile = (context?: Pick<UnpluginBuildContext, 'addWatchFile'>): void => {
			if (!dirty) return;
			// Set dirty=false only after success; stale generated code must never mask an error.
			generator ??= createGenerator(ts, configPath);
			const next = generator.generate();
			watched = new Set([...generator.dependencies].map(cleanId));
			if (context) {
				for (const file of watched) {
					if (!file.includes('/node_modules/')) context.addWatchFile(file);
				}
				context.addWatchFile(configPath);
			}
			compiled = new Map([...next].map(([file, output]) => [cleanId(file), output]));
			dirty = false;
		};

		return {
			name: 'mappergen',
			enforce: 'pre',

			buildStart() {
				dirty = true;
				// esbuild takes watch files per loaded file only; they are added as mapper files are served.
				compile(meta.framework === 'esbuild' ? undefined : this);
			},

			watchChange(id, change) {
				invalidate(id, change.event);
			},

			transformInclude(id) {
				return isSource(cleanId(id));
			},

			transform(code, id) {
				compile(this);
				const generated = compiled.get(cleanId(id));
				if (generated === undefined) return null;
				served.add(id.split('?')[0] ?? id);

				// Generation and source maps use the original source. Never discard another plugin's edits.
				const original = generated.map.sourcesContent?.[0];
				if (code.replace(/^\uFEFF/, '') !== original?.replace(/^\uFEFF/, '')) {
					// Re-read on the next attempt: the bundler and the compiler may have seen different saves.
					dirty = true;
					this.error(
						`MapperGen: ${cleanId(id)} differs from the source used for generation. The file may have changed during the build; retry after saving. If this persists, check plugin order: MapperGen has to run before plugins that transform mapper files.`,
					);
					return null;
				}
				return generated;
			},

			vite: {
				config() {
					return { ssr: { noExternal: ['mappergen'] } };
				},

				configResolved(config) {
					const resolved = resolve(config.root, project);
					if (resolved !== configPath) {
						configPath = resolved;
						generator = undefined;
						dirty = true;
					}
				},

				configureServer(viteServer) {
					server = viteServer;
					const onChange = (file: string) => invalidate(file, 'update');
					const onAdd = (file: string) => invalidate(file, 'create');
					const onUnlink = (file: string) => invalidate(file, 'delete');
					server.watcher.on('change', onChange);
					server.watcher.on('add', onAdd);
					server.watcher.on('unlink', onUnlink);

					unsubscribe = () => {
						viteServer.watcher.off('change', onChange);
						viteServer.watcher.off('add', onAdd);
						viteServer.watcher.off('unlink', onUnlink);
					};
					server.httpServer?.once('close', unsubscribe);
				},

				handleHotUpdate(context) {
					if (!relevant(context.file, 'update')) return;
					invalidate(context.file, 'update');
					return [
						...new Set([
							...context.modules,
							...[...served].flatMap((id) => [
								...(context.server.moduleGraph.getModulesByFile(id) ?? []),
							]),
						]),
					];
				},

				closeBundle() {
					unsubscribe?.();
				},
			},
		};
	},
);
