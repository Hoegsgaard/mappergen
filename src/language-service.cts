// A tsserver plugin: mapping errors, completions and renames inside rule tags, without a build.
import type TypeScript from '@typescript/typescript6';

import { analyze } from './compiler/analyze.js';
import { createDiagnostics, type DiagnosticEntry } from './compiler/diagnostics.js';
import { hasModifier, isMapper, jsDocTags, tagText } from './compiler/syntax.js';

type TS = typeof TypeScript;
const RULE_TAGS = new Set(['map', 'default', 'ignore', 'inverse', 'patch']);
const ERROR_CODE = 70001;
/** `target = method(source)` or `target = source`, with the position of each part. */
const RULE = /^(\S+)\s*=\s*(?:([\w$]+(?:\.[\w$]+)?)\s*\(\s*([^)]*?)\s*\)|(\S*))\s*$/d;

/** A rule tag on a mapping method, with where its text sits in the file. */
interface RuleSite {
	method: TypeScript.MethodDeclaration;
	mapperClass: TypeScript.ClassDeclaration;
	tag: TypeScript.JSDocTag;
	name: string;
	text: string;
	/** Offset of `text` in the file. */
	start: number;
	/** The end of the line the rule is on, where the cursor may still be writing it. */
	end: number;
}

/** A dotted path in a rule, split into its segments and their offsets in the file. */
interface Segment {
	name: string;
	start: number;
}

function init(modules: { typescript: TS }): {
	create(info: TypeScript.server.PluginCreateInfo): TypeScript.LanguageService;
} {
	const ts = modules.typescript;

	function create(info: TypeScript.server.PluginCreateInfo): TypeScript.LanguageService {
		const service = info.languageService;
		const log = (message: string): void =>
			info.project.projectService.logger.info(`[mappergen] ${message}`);
		const [major] = (ts.version ?? '0').split('.').map(Number);
		if (!major || major < 5) {
			log(`TypeScript ${ts.version} is too old for the plugin; it needs 5.0 or later.`);
			return service;
		}

		const proxy: TypeScript.LanguageService = Object.create(null);
		for (const key of Object.keys(service) as (keyof TypeScript.LanguageService)[]) {
			const member = service[key] as unknown;
			(proxy as unknown as Record<string, unknown>)[key] =
				typeof member === 'function'
					? (...args: unknown[]) => (member as Function).apply(service, args)
					: member;
		}

		// One analysis per program: the editor asks file by file, the generator answers for all.
		let analyzedProgram: TypeScript.Program | undefined;
		let analyzed: readonly DiagnosticEntry[] = [];
		function entriesOf(program: TypeScript.Program): readonly DiagnosticEntry[] {
			if (program === analyzedProgram) return analyzed;
			const roots = program
				.getSourceFiles()
				.filter(
					(file) =>
						!file.isDeclarationFile &&
						!file.fileName.includes('/node_modules/') &&
						file.text.includes('@map'),
				)
				.map((file) => file.fileName);
			const diagnostics = createDiagnostics();
			try {
				if (roots.length) analyze(ts, program, roots, diagnostics);
			} catch (error) {
				log(`analysis failed: ${error instanceof Error ? error.message : String(error)}`);
			}
			analyzedProgram = program;
			analyzed = diagnostics.entries;
			return analyzed;
		}

		proxy.getSemanticDiagnostics = (fileName) => {
			const prior = service.getSemanticDiagnostics(fileName);
			const program = service.getProgram();
			const file = program?.getSourceFile(fileName);
			if (!program || !file || !file.text.includes('@map')) return prior;
			const own = entriesOf(program)
				.filter((entry) => entry.fileName === file.fileName)
				.map((entry): TypeScript.Diagnostic => ({
					file,
					start: entry.start,
					length: entry.length,
					messageText: entry.message,
					category: ts.DiagnosticCategory.Error,
					code: ERROR_CODE,
					source: 'mappergen',
				}));
			return own.length ? [...prior, ...own] : prior;
		};

		/** The rule tags of every mapping method in a file. */
		function ruleSites(file: TypeScript.SourceFile): RuleSite[] {
			const sites: RuleSite[] = [];
			const add = (
				tag: TypeScript.JSDocTag,
				method: TypeScript.MethodDeclaration,
				mapperClass: TypeScript.ClassDeclaration,
			): void => {
				const name = tag.tagName.text;
				if (!RULE_TAGS.has(name) || (tag.comment !== undefined && typeof tag.comment !== 'string'))
					return;
				// A rule is the rest of the tag's line, after the tag name and the spaces that follow it.
				const after = file.text.slice(tag.tagName.end, tag.end);
				const leading = /^[ \t]*/.exec(after)![0].length;
				const start = tag.tagName.end + leading;
				const line = after.slice(leading).split('\n')[0]!;
				const text = line.trimEnd();
				sites.push({ method, mapperClass, tag, name, text, start, end: start + line.length });
			};
			for (const statement of file.statements) {
				if (!ts.isClassDeclaration(statement) || !isMapper(ts, statement)) continue;
				const methods = statement.members.filter(
					(member): member is TypeScript.MethodDeclaration =>
						ts.isMethodDeclaration(member) &&
						hasModifier(ts, member, ts.SyntaxKind.AbstractKeyword),
				);
				for (const method of methods)
					for (const tag of jsDocTags(ts, method)) add(tag, method, statement);
				// A rule on the mapper is read against every mapping method; one site each.
				for (const tag of jsDocTags(ts, statement))
					for (const method of methods) add(tag, method, statement);
			}
			return sites;
		}

		function segmentsOf(path: string, start: number): Segment[] {
			if (path === '.' || path === '' || path === '*') return [];
			const segments: Segment[] = [];
			let offset = 0;
			for (const name of path.split('.')) {
				segments.push({ name, start: start + offset });
				offset += name.length + 1;
			}
			return segments;
		}

		interface MethodTypes {
			sources: { name: string; type: TypeScript.Type }[];
			target: TypeScript.Type | undefined;
		}

		/** What a method maps from and to, read the way the generator reads a signature. */
		function typesOf(
			checker: TypeScript.TypeChecker,
			method: TypeScript.MethodDeclaration,
		): MethodTypes {
			const signature = checker.getSignatureFromDeclaration(method);
			if (!signature) return { sources: [], target: undefined };
			const parameters = signature.parameters.map((parameter) => ({
				name: parameter.name,
				type: checker.getTypeOfSymbol(parameter),
			}));
			const returned = checker.getReturnTypeOfSignature(signature);
			const update = Boolean(returned.flags & ts.TypeFlags.Void) && parameters.length > 1;
			return {
				sources: update ? parameters.slice(1) : parameters,
				target: update ? parameters[0]?.type : returned,
			};
		}

		/** Walk a source path to the type each segment reads, as far as the types go. */
		function walk(
			checker: TypeScript.TypeChecker,
			types: MethodTypes,
			segments: readonly string[],
		): (TypeScript.Symbol | undefined)[] {
			const symbols: (TypeScript.Symbol | undefined)[] = [];
			let current: TypeScript.Type | undefined;
			let index = 0;
			const [first] = segments;
			const named =
				types.sources.length > 1 ? types.sources.find((s) => s.name === first) : undefined;
			if (named) {
				symbols.push(undefined);
				current = named.type;
				index = 1;
			} else if (types.sources.length === 1) current = types.sources[0]!.type;
			else if (first !== undefined) {
				current = types.sources.find((s) =>
					checker.getPropertyOfType(checker.getNonNullableType(s.type), first),
				)?.type;
			}
			for (; index < segments.length; index++) {
				const property =
					current &&
					checker.getPropertyOfType(checker.getNonNullableType(current), segments[index]!);
				symbols.push(property);
				current = property && checker.getTypeOfSymbol(property);
			}
			return symbols;
		}

		/** The properties along a target path, nested targets included. */
		function walkTarget(
			checker: TypeScript.TypeChecker,
			target: TypeScript.Type,
			segments: readonly string[],
		): (TypeScript.Symbol | undefined)[] {
			const symbols: (TypeScript.Symbol | undefined)[] = [];
			let current: TypeScript.Type | undefined = target;
			for (const segment of segments) {
				const property: TypeScript.Symbol | undefined =
					current && checker.getPropertyOfType(checker.getNonNullableType(current), segment);
				symbols.push(property);
				current = property && checker.getTypeOfSymbol(property);
			}
			return symbols;
		}

		/** The property symbols a rule names, with where each is written. */
		function referencesIn(
			checker: TypeScript.TypeChecker,
			site: RuleSite,
		): { symbol: TypeScript.Symbol; start: number; length: number }[] {
			const found: { symbol: TypeScript.Symbol; start: number; length: number }[] = [];
			const types = typesOf(checker, site.method);
			const add = (symbol: TypeScript.Symbol | undefined, segment: Segment): void => {
				if (symbol) found.push({ symbol, start: segment.start, length: segment.name.length });
			};
			const targetSegments = (path: string, start: number): void => {
				const segments = segmentsOf(path, start);
				if (!types.target || /^["'\d-]/.test(segments[0]?.name ?? '"')) return;
				walkTarget(
					checker,
					types.target,
					segments.map((s) => s.name),
				).forEach((symbol, index) => add(symbol, segments[index]!));
			};
			const sourceSegments = (path: string, start: number): void => {
				if (/^["'\d-]|^(true|false|null)$/.test(path)) return;
				const segments = segmentsOf(path, start);
				walk(
					checker,
					types,
					segments.map((s) => s.name),
				).forEach((symbol, index) => add(symbol, segments[index]!));
			};
			if (site.name === 'ignore' || site.name === 'default') {
				const match = /^(\S+)/d.exec(site.text);
				if (match?.indices?.[1]) targetSegments(match[1]!, site.start + match.indices[1][0]);
				return found;
			}
			if (site.name !== 'map') return found;
			const match = RULE.exec(site.text);
			const indices = match?.indices;
			if (!match || !indices) return found;
			targetSegments(match[1]!, site.start + indices[1]![0]);
			const sourceGroup = match[3] !== undefined ? 3 : 4;
			const source = match[sourceGroup];
			if (!source) return found;
			const base = site.start + indices[sourceGroup]![0];
			// A method's arguments are each a path of their own.
			let offset = 0;
			for (const part of source.split(',')) {
				const name = part.trim();
				if (name) sourceSegments(name, base + offset + part.indexOf(name));
				offset += part.length + 1;
			}
			return found;
		}

		function sameProperty(a: TypeScript.Symbol, b: TypeScript.Symbol): boolean {
			if (a === b) return true;
			const declarations = new Set(a.declarations ?? []);
			return (b.declarations ?? []).some((declaration) => declarations.has(declaration));
		}

		/** The property a rename at this position is about: a declaration or reference, or a rule segment. */
		function propertyAt(
			program: TypeScript.Program,
			fileName: string,
			position: number,
		):
			| {
					symbol: TypeScript.Symbol;
					declaration?: TypeScript.Node;
					inRule?: { start: number; length: number };
			  }
			| undefined {
			const checker = program.getTypeChecker();
			const file = program.getSourceFile(fileName);
			if (!file) return undefined;
			const covering = ruleSites(file).filter(
				(site) => position >= site.start && position <= site.end,
			);
			for (const site of covering) {
				const hit = referencesIn(checker, site).find(
					(reference) =>
						position >= reference.start && position <= reference.start + reference.length,
				);
				if (hit) return { symbol: hit.symbol, inRule: { start: hit.start, length: hit.length } };
			}
			if (covering.length) return undefined;
			const token = tokenAt(file, position);
			if (!token || !ts.isIdentifier(token)) return undefined;
			let symbol = checker.getSymbolAtLocation(token);
			if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
			if (!symbol || !(symbol.flags & (ts.SymbolFlags.Property | ts.SymbolFlags.Accessor)))
				return undefined;
			return { symbol, declaration: token };
		}

		function tokenAt(file: TypeScript.SourceFile, position: number): TypeScript.Node | undefined {
			function find(node: TypeScript.Node): TypeScript.Node | undefined {
				if (position < node.getStart(file) || position > node.end) return undefined;
				return ts.forEachChild(node, find) ?? node;
			}
			return find(file);
		}

		/** Every rule segment in the program that names the property. */
		function ruleLocations(
			program: TypeScript.Program,
			symbol: TypeScript.Symbol,
		): TypeScript.RenameLocation[] {
			const checker = program.getTypeChecker();
			const locations: TypeScript.RenameLocation[] = [];
			// A rule on the mapper is one site per method; the segment is renamed once.
			const seen = new Set<string>();
			for (const file of program.getSourceFiles()) {
				if (file.isDeclarationFile || !file.text.includes('@map')) continue;
				for (const site of ruleSites(file))
					for (const reference of referencesIn(checker, site))
						if (
							sameProperty(reference.symbol, symbol) &&
							!seen.has(`${file.fileName}:${reference.start}`)
						) {
							seen.add(`${file.fileName}:${reference.start}`);
							locations.push({
								fileName: file.fileName,
								textSpan: { start: reference.start, length: reference.length },
							});
						}
			}
			return locations;
		}

		proxy.getRenameInfo = (fileName, position, preferences) => {
			const prior = service.getRenameInfo(fileName, position, preferences);
			if (prior.canRename) return prior;
			const program = service.getProgram();
			const hit = program && propertyAt(program, fileName, position);
			if (!hit?.inRule) return prior;
			return {
				canRename: true,
				displayName: hit.symbol.name,
				fullDisplayName: hit.symbol.name,
				kind: ts.ScriptElementKind.memberVariableElement,
				kindModifiers: '',
				triggerSpan: hit.inRule,
			};
		};

		proxy.findRenameLocations = (
			fileName,
			position,
			findInStrings,
			findInComments,
			preferences,
		) => {
			const rename = (file: string, at: number): readonly TypeScript.RenameLocation[] | undefined =>
				service.findRenameLocations(
					file,
					at,
					findInStrings,
					findInComments,
					preferences as TypeScript.UserPreferences,
				);
			const program = service.getProgram();
			const hit = program && propertyAt(program, fileName, position);
			if (!program || !hit) return rename(fileName, position);
			if (hit.inRule) {
				// From inside a rule, rename the property itself; its own locations come from the declaration.
				const declaration = hit.symbol.declarations?.find(
					(node): node is TypeScript.Declaration & { name: TypeScript.Identifier } =>
						'name' in node &&
						node.name !== undefined &&
						ts.isIdentifier(node.name as TypeScript.Node),
				);
				const own = declaration
					? (rename(declaration.getSourceFile().fileName, declaration.name.getStart()) ?? [])
					: [];
				return [...own, ...ruleLocations(program, hit.symbol)];
			}
			const prior = rename(fileName, position);
			return prior ? [...prior, ...ruleLocations(program, hit.symbol)] : prior;
		};

		proxy.getCompletionsAtPosition = (fileName, position, options, formatting) => {
			const prior = service.getCompletionsAtPosition(fileName, position, options, formatting);
			const program = service.getProgram();
			const file = program?.getSourceFile(fileName);
			if (!program || !file || !file.text.includes('@map')) return prior;
			// A rule on the mapper has a site per method; the names of all of them fit.
			const covering = ruleSites(file).filter(
				(candidate) => position >= candidate.start && position <= candidate.end,
			);
			const [site] = covering;
			if (!site) return prior;
			const seen = new Set<string>();
			const names = covering
				.flatMap((candidate) =>
					completionsFor(
						program.getTypeChecker(),
						candidate,
						file.text.slice(candidate.start, position),
					),
				)
				.filter(({ name }) => !seen.has(name) && seen.add(name));
			if (!names.length) return prior;
			return {
				isGlobalCompletion: false,
				isMemberCompletion: false,
				isNewIdentifierLocation: false,
				entries: names.map(({ name, kind }) => ({
					name,
					kind,
					kindModifiers: '',
					sortText: '0',
				})),
			};
		};

		/** The names that fit at the end of the rule text written so far. */
		function completionsFor(
			checker: TypeScript.TypeChecker,
			site: RuleSite,
			written: string,
		): { name: string; kind: TypeScript.ScriptElementKind }[] {
			const field = ts.ScriptElementKind.memberVariableElement;
			const methodKind = ts.ScriptElementKind.memberFunctionElement;
			const classKind = ts.ScriptElementKind.classElement;
			const types = typesOf(checker, site.method);
			const fieldsOf = (type: TypeScript.Type | undefined) =>
				type
					? checker
							.getPropertiesOfType(checker.getNonNullableType(type))
							.filter((property) => !(property.flags & ts.SymbolFlags.Method))
							.map((property) => ({ name: property.name, kind: field }))
					: [];
			const methodsOf = (mapperClass: TypeScript.ClassDeclaration, abstractOnly: boolean) =>
				mapperClass.members
					.filter(
						(member): member is TypeScript.MethodDeclaration =>
							ts.isMethodDeclaration(member) &&
							ts.isIdentifier(member.name) &&
							member !== site.method &&
							(!abstractOnly || hasModifier(ts, member, ts.SyntaxKind.AbstractKeyword)),
					)
					.map((member) => ({
						name: (member.name as TypeScript.Identifier).text,
						kind: methodKind,
					}));
			const otherMappers = () => {
				const mappers: { name: string; kind: TypeScript.ScriptElementKind }[] = [];
				for (const other of program!.getSourceFiles()) {
					if (other.isDeclarationFile || !other.text.includes('@mapper')) continue;
					for (const statement of other.statements)
						if (
							ts.isClassDeclaration(statement) &&
							statement.name &&
							isMapper(ts, statement) &&
							statement !== site.mapperClass
						)
							mappers.push({ name: statement.name.text, kind: classKind });
				}
				return mappers;
			};
			const mapperNamed = (name: string): TypeScript.ClassDeclaration | undefined => {
				for (const other of program!.getSourceFiles())
					for (const statement of other.statements)
						if (
							ts.isClassDeclaration(statement) &&
							statement.name?.text === name &&
							isMapper(ts, statement)
						)
							return statement;
				return undefined;
			};
			/** Fields reachable from a source path prefix such as `address.` or `viewer.org.`. */
			const sourceFields = (prefix: string) => {
				const segments = prefix.split('.');
				segments.pop();
				if (!segments.length) {
					const roots =
						types.sources.length > 1
							? types.sources.map((source) => ({ name: source.name, kind: field }))
							: [];
					return [...roots, ...types.sources.flatMap((source) => fieldsOf(source.type))];
				}
				const symbols = walk(checker, types, segments);
				const last = symbols[symbols.length - 1];
				if (last) return fieldsOf(checker.getTypeOfSymbol(last));
				const named =
					types.sources.length > 1 && segments.length === 1
						? types.sources.find((s) => s.name === segments[0])
						: undefined;
				return named ? fieldsOf(named.type) : [];
			};

			const program = service.getProgram();
			if (site.name === 'patch') return [];
			if (site.name === 'inverse')
				return written.includes(' ') ? [] : methodsOf(site.mapperClass, true);
			const equals = written.indexOf('=');
			if (equals < 0) {
				if (/\s\S*$/.test(written)) return [];
				// Inside a nested target path, the fields of the object the path has reached.
				const dot = written.lastIndexOf('.');
				if (dot >= 0) {
					const symbols = types.target
						? walkTarget(checker, types.target, written.slice(0, dot).split('.'))
						: [];
					const last = symbols[symbols.length - 1];
					return last ? fieldsOf(checker.getTypeOfSymbol(last)) : [];
				}
				return [
					...(site.name === 'ignore' ? [{ name: '*', kind: field }] : []),
					...fieldsOf(types.target),
				];
			}
			if (site.name !== 'map') return [];
			const rhs = written.slice(equals + 1).trimStart();
			const open = rhs.indexOf('(');
			if (open >= 0) {
				// After a comma, the next argument starts over.
				const inner = rhs.slice(open + 1);
				return sourceFields(inner.slice(inner.lastIndexOf(',') + 1).trimStart());
			}
			if (rhs.includes(' ')) return [];
			const dot = rhs.lastIndexOf('.');
			if (dot >= 0) {
				const qualifier = rhs.slice(0, dot);
				const mapper = !qualifier.includes('.') && mapperNamed(qualifier);
				if (mapper) return methodsOf(mapper, true);
				return sourceFields(rhs);
			}
			return [...sourceFields(rhs), ...methodsOf(site.mapperClass, false), ...otherMappers()];
		}

		proxy.getSupportedCodeFixes = (fileName) => [
			...service.getSupportedCodeFixes(fileName),
			String(ERROR_CODE),
		];

		proxy.getCodeFixesAtPosition = (
			fileName,
			start,
			end,
			errorCodes,
			formatOptions,
			preferences,
		) => {
			const prior = service.getCodeFixesAtPosition(
				fileName,
				start,
				end,
				errorCodes,
				formatOptions,
				preferences,
			);
			if (!errorCodes.includes(ERROR_CODE)) return prior;
			const program = service.getProgram();
			const file = program?.getSourceFile(fileName);
			if (!program || !file || !file.text.includes('@map')) return prior;
			const fixes = entriesOf(program)
				.filter(
					(entry) =>
						entry.fileName === file.fileName &&
						entry.start <= end &&
						entry.start + entry.length >= start,
				)
				.flatMap((entry) => fixesFor(file, entry));
			return fixes.length ? [...prior, ...fixes] : prior;
		};

		/** The declaration an error is reported on: the method or class, or the one a tag belongs to. */
		function declarationAt(
			file: TypeScript.SourceFile,
			position: number,
		): TypeScript.MethodDeclaration | TypeScript.ClassDeclaration | undefined {
			let node = tokenAt(file, position);
			// A tag sits in the comment before its declaration, which no child node covers.
			const children: readonly TypeScript.Node[] | undefined =
				node && ts.isSourceFile(node)
					? node.statements
					: node && ts.isClassDeclaration(node)
						? node.members
						: undefined;
			const owner = children?.find(
				(child) => child.getFullStart() <= position && position < child.getStart(file),
			);
			if (owner) node = owner;
			while (node && !ts.isMethodDeclaration(node) && !ts.isClassDeclaration(node))
				node = node.parent;
			return node;
		}

		function lineStartOf(text: string, position: number): number {
			return text.lastIndexOf('\n', position - 1) + 1;
		}

		function indentOf(text: string, position: number): string {
			const start = lineStartOf(text, position);
			return /^[ \t]*/.exec(text.slice(start, position))![0];
		}

		function fix(
			file: TypeScript.SourceFile,
			fixName: string,
			description: string,
			span: TypeScript.TextSpan,
			newText: string,
		): TypeScript.CodeFixAction {
			return {
				fixName,
				description,
				changes: [{ fileName: file.fileName, textChanges: [{ span, newText }] }],
			};
		}

		/** Add a tag to a declaration's JSDoc, opening a one-line comment up or writing a new one. */
		function addTag(
			file: TypeScript.SourceFile,
			node: TypeScript.Node,
			tag: string,
		): { span: TypeScript.TextSpan; newText: string } {
			const text = file.text;
			const doc = ts.getJSDocCommentsAndTags(node).find(ts.isJSDoc);
			const indent = indentOf(text, node.getStart(file));
			if (!doc)
				return {
					span: { start: node.getStart(file), length: 0 },
					newText: `/** ${tag} */\n${indent}`,
				};
			const docText = text.slice(doc.getStart(file), doc.end);
			if (docText.includes('\n')) {
				const closing = lineStartOf(text, doc.end - 2);
				return { span: { start: closing, length: 0 }, newText: `${indent} * ${tag}\n` };
			}
			const inner = docText.slice(3, -2).trim();
			return {
				span: { start: doc.getStart(file), length: docText.length },
				newText: `/**\n${indent} * ${inner}\n${indent} * ${tag}\n${indent} */`,
			};
		}

		/** Take a tag out of its JSDoc, and the comment with it when nothing else is left. */
		function removeTag(
			file: TypeScript.SourceFile,
			tag: TypeScript.JSDocTag,
		): { span: TypeScript.TextSpan; newText: string } {
			const text = file.text;
			const doc = tag.parent as TypeScript.JSDoc;
			const alone = (doc.tags?.length ?? 0) === 1 && !doc.comment;
			if (alone) {
				const owner = doc.parent;
				return {
					span: { start: doc.getStart(file), length: owner.getStart(file) - doc.getStart(file) },
					newText: '',
				};
			}
			const tagStart = tag.getStart(file);
			const docStart = doc.getStart(file);
			if (lineStartOf(text, tagStart) <= docStart) {
				// A one-line comment with several tags: cut this tag and the space after it.
				const next = doc.tags?.find((other) => other.getStart(file) > tagStart);
				const end = next ? next.getStart(file) : doc.end - 2;
				return { span: { start: tagStart, length: end - tagStart }, newText: '' };
			}
			const lineStart = lineStartOf(text, tagStart);
			const lineEnd = text.indexOf('\n', tagStart) + 1;
			return { span: { start: lineStart, length: lineEnd - lineStart }, newText: '' };
		}

		function fixesFor(
			file: TypeScript.SourceFile,
			entry: DiagnosticEntry,
		): TypeScript.CodeFixAction[] {
			const text = file.text;
			const declaration = declarationAt(file, entry.start);
			if (!declaration) return [];
			const tag = jsDocTags(ts, declaration).find(
				(candidate) => candidate.getStart(file) === entry.start,
			);
			const fixes: TypeScript.CodeFixAction[] = [];

			const unmapped = /^Unmapped target '([^']+)'/.exec(entry.message);
			if (unmapped && ts.isMethodDeclaration(declaration)) {
				const target = unmapped[1]!;
				const { span, newText } = addTag(file, declaration, `@ignore ${target}`);
				fixes.push(fix(file, 'mappergenIgnore', `Ignore target '${target}'`, span, newText));
			}

			if (
				tag &&
				/changes nothing|is already a rule on the mapper|^Duplicate /.test(entry.message)
			) {
				const { span, newText } = removeTag(file, tag);
				fixes.push(
					fix(
						file,
						'mappergenRemoveRule',
						`Remove '@${tag.tagName.text} ${tagText(tag)}'`,
						span,
						newText,
					),
				);
			}

			const unknown = /^Unknown tag '@(\w+)'\. Did you mean '@(\w+)'\?/.exec(entry.message);
			if (unknown && tag) {
				const span = { start: tag.tagName.getStart(file), length: tag.tagName.getWidth(file) };
				fixes.push(
					fix(file, 'mappergenRenameTag', `Change to '@${unknown[2]}'`, span, unknown[2]!),
				);
			}

			const converter = /Add a converter such as (.+?) to the mapper/.exec(entry.message);
			if (converter) {
				const mapperClass = ts.isClassDeclaration(declaration) ? declaration : declaration.parent;
				if (ts.isClassDeclaration(mapperClass)) {
					const [member] = mapperClass.members;
					const indent = member ? indentOf(text, member.getStart(file)) : '\t';
					const closing = lineStartOf(text, mapperClass.end - 1);
					const signature = converter[1]!;
					const body = `\n${indent}protected ${signature} {\n${indent}${indent || '\t'}throw new Error('Not implemented');\n${indent}}\n`;
					fixes.push(
						fix(
							file,
							'mappergenAddConverter',
							`Add converter '${signature}'`,
							{ start: closing, length: 0 },
							body,
						),
					);
				}
			}

			const unused = /^Converter '(\w+)' is never used/.exec(entry.message);
			if (unused && ts.isMethodDeclaration(declaration)) {
				const start = lineStartOf(text, declaration.getFullStart() + 1);
				const end = text.indexOf('\n', declaration.end) + 1 || declaration.end;
				fixes.push(
					fix(
						file,
						'mappergenRemoveConverter',
						`Remove converter '${unused[1]}'`,
						{ start, length: end - start },
						'',
					),
				);
			}
			return fixes;
		}

		return proxy;
	}

	return { create };
}

export = init;
