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

export interface CallResolver {
	resolve(
		ref: MethodRef,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): ResolvedCall;
}

export function formatMethodRef(ref: MethodRef): string {
	return ref.mapper ? `${ref.mapper}.${ref.method}` : ref.method;
}

export function createCallResolver(
	ctx: AnalysisContext,
	mappedFiles: readonly TypeScript.SourceFile[],
): CallResolver {
	const { ts, checker, roots, imports } = ctx;
	function fail(node: TypeScript.Node, message: string): never {
		return ctx.diagnostics.fail(node, message);
	}

	// A rule may name any mapper the build generates, so a file does not have to import it.
	// Collected up front because the caller may be compiled first.
	const mappersByName = new Map<string, TypeScript.ClassDeclaration[]>();
	for (const file of mappedFiles) {
		for (const statement of file.statements) {
			if (!ts.isClassDeclaration(statement) || !statement.name || !isMapper(ts, statement))
				continue;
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
		// Module resolution substitutes the source extension, so the output one is emitted.
		const path = relative(dirname(from.fileName), mapper.getSourceFile().fileName)
			.split(sep)
			.join('/')
			.replace(/\.tsx?$/, '.js')
			.replace(/\.mts$/, '.mjs')
			.replace(/\.cts$/, '.cjs');

		// Keyed by the qualifier: unique within the file, where a class name is not —
		// two files may export mappers of the same name, imported under local aliases.
		return imports.add(
			from.fileName,
			`__mappergenMapper${qualifier}`,
			path.startsWith('.') ? path : `./${path}`,
			{ kind: 'named', exported },
		);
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

		return {
			callee: `this.${ref.method}`,
			signature: signatureOf(declaration, label),
			generated: abstract !== undefined,
		};
	}

	function resolveMapper(
		qualifier: string,
		label: string,
		method: TypeScript.MethodDeclaration,
		file: TypeScript.SourceFile,
	): { owner: TypeScript.ClassDeclaration; reference: string } {
		const alias = checker.resolveName(
			qualifier,
			method,
			ts.SymbolFlags.Class | ts.SymbolFlags.Alias,
			false,
		);
		const symbol =
			alias && alias.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(alias) : alias;
		const declaration = symbol?.declarations?.find(ts.isClassDeclaration);

		if (symbol && declaration) {
			if (!isMapper(ts, declaration))
				fail(
					method,
					`'${label}': '${qualifier}' must be a @mapper class in scope or in the mapping project.`,
				);
			// Only a mapper the build generates ever receives its marker.
			if (!roots.includes(declaration.getSourceFile().fileName))
				fail(
					method,
					`'${label}': '${qualifier}' is not part of the mapping project, so it is never generated.`,
				);
			// An erased import leaves nothing to call, so generate one instead.
			// The mapper is imported under the name it exports, not a local alias.
			const reference = isTypeOnlyImport(ts, alias)
				? referenceMapper(file, declaration, qualifier, symbol.name)
				: qualifier;
			return { owner: declaration, reference };
		}

		const candidates = mappersByName.get(qualifier) ?? [];
		if (candidates.length > 1)
			fail(
				method,
				`'${label}': '${qualifier}' names more than one @mapper class in the project (${candidates
					.map((candidate) => candidate.getSourceFile().fileName)
					.join(', ')}). Import the one you mean, or rename one.`,
			);
		const [found] = candidates;
		if (!found)
			fail(
				method,
				`'${label}': '${qualifier}' must be a @mapper class in scope or in the mapping project.`,
			);
		// Looked up by name, so the qualifier is the exported name.
		return { owner: found, reference: referenceMapper(file, found, qualifier, qualifier) };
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
		if (!mapping)
			fail(
				method,
				candidates.some((m) => !!m.body)
					? `'${label}' is a converter; another mapper can only call mapping methods.`
					: `'${label}' is not a mapping method on '${ref.mapper}'.`,
			);
		if (!isPublic(mapping)) fail(method, `Mapping method '${label}' must be public.`);

		return {
			callee: `${RUNTIME_ALIAS}(${reference}).${ref.method}`,
			signature: signatureOf(mapping, label),
			generated: true,
		};
	}

	return { resolve };
}
