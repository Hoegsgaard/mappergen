import { dirname, relative, sep } from 'node:path';

import type TypeScript from '@typescript/typescript6';

import type { AnalysisContext } from './context.js';
import { RUNTIME_ALIAS, type MethodRef } from './model.js';
import { hasModifier, isMapper, isTypeOnlyImport } from './syntax.js';

export interface ResolvedCall {
	/** How generated code calls the method: `this.toDto`, or another mapper's cached instance. */
	callee: string;
	signature: TypeScript.Signature;
	/** True for an abstract mapping method, whose body the build generates; false for a handwritten converter. */
	generated: boolean;
}

/** A method a rule could name: its types, and whether the build generates it. */
export interface MethodCandidate {
	/** As a rule would write it: `toUser`, or `UserMapping.toUser` on another mapper. */
	label: string;
	owner: TypeScript.ClassDeclaration;
	declaration: TypeScript.MethodDeclaration;
	signature: TypeScript.Signature;
	generated: boolean;
}

export interface CallResolver {
	resolve(
		ref: MethodRef,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): ResolvedCall;
	/** Every one-parameter method a rule could name without an error, this mapper's first, then the other mappers' mapping methods. */
	candidates(mapperClass: TypeScript.ClassDeclaration): MethodCandidate[][];
	/** Whether some rule names the method or some field is mapped by it. */
	isUsed(declaration: TypeScript.MethodDeclaration): boolean;
	/** How generated code in `file` calls a candidate. */
	calleeFor(
		candidate: MethodCandidate,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): string;
}

export function formatMethodRef(ref: MethodRef): string {
	return ref.mapper ? `${ref.mapper}.${ref.method}` : ref.method;
}

export function createCallResolver(
	ctx: AnalysisContext,
	mappedFiles: readonly TypeScript.SourceFile[],
): CallResolver {
	const { ts, checker, options, roots, imports } = ctx;
	function fail(node: TypeScript.Node, message: string): never {
		return ctx.diagnostics.fail(node, message);
	}

	// A rule may name any mapper the build generates, so a file does not have to import it.
	// Collected up front because the caller may be compiled first.
	const mappers: TypeScript.ClassDeclaration[] = [];
	const mappersByName = new Map<string, TypeScript.ClassDeclaration[]>();
	for (const file of mappedFiles) {
		for (const statement of file.statements) {
			if (!ts.isClassDeclaration(statement) || !statement.name || !isMapper(ts, statement))
				continue;
			mappers.push(statement);
			const name = statement.name.text;
			mappersByName.set(name, [...(mappersByName.get(name) ?? []), statement]);
		}
	}

	/** Name another mapper in generated code, importing it into that file once. */
	function referenceMapper(
		from: TypeScript.SourceFile,
		mapper: TypeScript.ClassDeclaration,
		qualifier: string,
		exported: string,
	): string {
		// Written the way the file writes its own relative imports, so it resolves wherever they do.
		const style = importStyle(from);
		const path = relative(dirname(from.fileName), mapper.getSourceFile().fileName)
			.split(sep)
			.join('/')
			.replace(/\.tsx?$/, style === 'ts' ? '.ts' : style === 'js' ? '.js' : '')
			.replace(/\.mts$/, style === 'ts' ? '.mts' : '.mjs')
			.replace(/\.cts$/, style === 'ts' ? '.cts' : '.cjs');

		// Keyed by the qualifier: unique within the file, where a class name is not —
		// two files may export mappers of the same name, imported under local aliases.
		return imports.add(
			from.fileName,
			`__mappergenMapper${qualifier}`,
			path.startsWith('.') ? path : `./${path}`,
			{ kind: 'named', exported },
		);
	}

	/** How the file spells relative imports: with the output extension, the source one, or none. */
	function importStyle(file: TypeScript.SourceFile): 'js' | 'ts' | 'none' {
		let seen = false;
		for (const statement of file.statements) {
			if (
				!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ||
				!statement.moduleSpecifier ||
				!ts.isStringLiteral(statement.moduleSpecifier) ||
				!statement.moduleSpecifier.text.startsWith('.')
			)
				continue;
			seen = true;
			const specifier = statement.moduleSpecifier.text;
			if (/\.[cm]?tsx?$/.test(specifier)) return 'ts';
			if (/\.[cm]?jsx?$/.test(specifier)) return 'js';
		}
		if (seen) return 'none';
		const resolution = options.moduleResolution;
		return resolution === ts.ModuleResolutionKind.Node16 ||
			resolution === ts.ModuleResolutionKind.NodeNext
			? 'js'
			: 'none';
	}

	function methodsNamed(
		owner: TypeScript.ClassDeclaration,
		name: string,
	): TypeScript.MethodDeclaration[] {
		return owner.members.filter(
			(m): m is TypeScript.MethodDeclaration =>
				ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name,
		);
	}

	function signatureOf(
		declaration: TypeScript.MethodDeclaration,
		label: string,
	): TypeScript.Signature {
		const signature = checker.getSignatureFromDeclaration(declaration);
		if (!signature) fail(declaration, `Unable to resolve the signature of '${label}'.`);
		return signature;
	}

	function isPublic(declaration: TypeScript.MethodDeclaration): boolean {
		return (
			!hasModifier(ts, declaration, ts.SyntaxKind.ProtectedKeyword) &&
			!hasModifier(ts, declaration, ts.SyntaxKind.PrivateKeyword)
		);
	}

	function resolveLocal(
		ref: MethodRef,
		label: string,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
	): ResolvedCall {
		const candidates = methodsNamed(mapperClass, ref.method);
		// The generator decides what a method is: abstract ones are generated, the rest are converters.
		const abstract = candidates.find((m) => hasModifier(ts, m, ts.SyntaxKind.AbstractKeyword));
		const concrete = candidates.find((m) => !!m.body);
		const declaration = abstract ?? concrete;
		if (!declaration)
			fail(method, `'${label}' is not a method on ${mapperClass.name?.text ?? 'the mapper'}.`);

		if (abstract) {
			if (!isPublic(abstract)) fail(method, `Mapping method '${label}' must be public.`);
		} else if (
			hasModifier(ts, declaration, ts.SyntaxKind.PrivateKeyword) ||
			hasModifier(ts, declaration, ts.SyntaxKind.StaticKeyword) ||
			declaration.typeParameters?.length
		) {
			fail(
				method,
				`Converter '${label}' must be a public or protected instance method without type parameters.`,
			);
		}

		used.add(declaration);
		return {
			callee: `this.${ref.method}`,
			signature: signatureOf(declaration, label),
			generated: abstract !== undefined,
		};
	}

	/** The mapper a qualifier names: an import in scope at `at`, or a mapper of that name in the project. */
	function findMapper(
		qualifier: string,
		label: string,
		at: TypeScript.Node,
	): { owner: TypeScript.ClassDeclaration; inScope: boolean } {
		const alias = checker.resolveName(
			qualifier,
			at,
			ts.SymbolFlags.Class | ts.SymbolFlags.Alias,
			false,
		);
		const symbol =
			alias && alias.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(alias) : alias;
		const declaration = symbol?.declarations?.find(ts.isClassDeclaration);

		if (symbol && declaration) {
			if (!isMapper(ts, declaration))
				fail(
					at,
					`'${label}': '${qualifier}' must be a @mapper class in scope or in the mapping project.`,
				);
			// Only a mapper the build generates ever receives its marker.
			if (!roots.includes(declaration.getSourceFile().fileName))
				fail(
					at,
					`'${label}': '${qualifier}' is not part of the mapping project, so it is never generated.`,
				);
			// An erased import leaves nothing to call at runtime.
			return { owner: declaration, inScope: !isTypeOnlyImport(ts, alias) };
		}

		const candidates = mappersByName.get(qualifier) ?? [];
		if (candidates.length > 1)
			fail(
				at,
				`'${label}': '${qualifier}' names more than one @mapper class in the project (${candidates
					.map((candidate) => candidate.getSourceFile().fileName)
					.join(', ')}). Import the one you mean, or rename one.`,
			);
		const [found] = candidates;
		if (!found)
			fail(
				at,
				`'${label}': '${qualifier}' must be a @mapper class in scope or in the mapping project.`,
			);
		return { owner: found, inScope: false };
	}

	function resolveMapper(
		qualifier: string,
		label: string,
		method: TypeScript.MethodDeclaration,
		file: TypeScript.SourceFile,
	): { owner: TypeScript.ClassDeclaration; reference: string } {
		const { owner, inScope } = findMapper(qualifier, label, method);
		// A mapper not in scope is imported under the name it exports, not a local alias.
		const reference = inScope
			? qualifier
			: referenceMapper(file, owner, qualifier, owner.name?.text ?? qualifier);
		return { owner, reference };
	}

	const used = new Set<TypeScript.MethodDeclaration>();
	function isMappingMethod(declaration: TypeScript.MethodDeclaration): boolean {
		return hasModifier(ts, declaration, ts.SyntaxKind.AbstractKeyword) && isPublic(declaration);
	}

	function isConverter(declaration: TypeScript.MethodDeclaration): boolean {
		return (
			!!declaration.body &&
			!hasModifier(ts, declaration, ts.SyntaxKind.PrivateKeyword) &&
			!hasModifier(ts, declaration, ts.SyntaxKind.StaticKeyword) &&
			!declaration.typeParameters?.length
		);
	}

	const candidateCache = new Map<TypeScript.ClassDeclaration, MethodCandidate[][]>();
	function candidates(mapperClass: TypeScript.ClassDeclaration): MethodCandidate[][] {
		const cached = candidateCache.get(mapperClass);
		if (cached) return cached;

		const collect = (owner: TypeScript.ClassDeclaration, local: boolean): MethodCandidate[] => {
			const found: MethodCandidate[] = [];
			for (const member of owner.members) {
				if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
				const generated = isMappingMethod(member);
				// Converters are found on their own mapper; across mappers, only mapping methods are found. A rule may still name a public one.
				if (!generated && !(local && isConverter(member))) continue;
				const signature = checker.getSignatureFromDeclaration(member);
				if (!signature || signature.parameters.length !== 1) continue;
				found.push({
					label: local ? member.name.text : `${owner.name?.text}.${member.name.text}`,
					owner,
					declaration: member,
					signature,
					generated,
				});
			}
			return found;
		};
		const tiers = [
			collect(mapperClass, true),
			mappers.filter((owner) => owner !== mapperClass).flatMap((owner) => collect(owner, false)),
		];
		candidateCache.set(mapperClass, tiers);
		return tiers;
	}

	function calleeFor(
		candidate: MethodCandidate,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): string {
		const name = candidate.declaration.name.getText();
		used.add(candidate.declaration);
		if (candidate.owner === mapperClass) return `this.${name}`;
		imports.add(file.fileName, RUNTIME_ALIAS, 'mappergen', {
			kind: 'named',
			exported: 'getMapper',
		});
		const exported = candidate.owner.name?.text ?? '';
		// A mapper in the same file is in scope under its own name; any other is imported.
		const reference =
			candidate.owner.getSourceFile() === file
				? exported
				: referenceMapper(file, candidate.owner, exported, exported);
		return `${RUNTIME_ALIAS}(${reference}).${name}`;
	}

	function resolve(
		ref: MethodRef,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): ResolvedCall {
		const label = formatMethodRef(ref);
		// A bare name, or the mapper's own name, stays local.
		if (!ref.mapper || ref.mapper === mapperClass.name?.text)
			return resolveLocal(ref, label, method, mapperClass);

		// Another mapper is reached through its cached instance, not `this`.
		imports.add(file.fileName, RUNTIME_ALIAS, 'mappergen', {
			kind: 'named',
			exported: 'getMapper',
		});
		const { owner, reference } = resolveMapper(ref.mapper, label, method, file);

		const candidates = methodsNamed(owner, ref.method);
		const mapping = candidates.find((m) => hasModifier(ts, m, ts.SyntaxKind.AbstractKeyword));
		const converter = candidates.find((m) => !!m.body);
		const declaration = mapping ?? converter;
		if (!declaration) fail(method, `'${label}' is not a method on '${ref.mapper}'.`);
		if (mapping) {
			if (!isPublic(mapping)) fail(method, `Mapping method '${label}' must be public.`);
		} else if (!isConverter(declaration) || !isPublic(declaration))
			fail(
				method,
				`'${label}' is a converter on another mapper; a public instance method without type parameters can be called from here.`,
			);

		used.add(declaration);
		return {
			callee: `${RUNTIME_ALIAS}(${reference}).${ref.method}`,
			signature: signatureOf(declaration, label),
			generated: mapping !== undefined,
		};
	}

	return {
		resolve,
		candidates,
		calleeFor,
		isUsed: (declaration) => used.has(declaration),
	};
}
