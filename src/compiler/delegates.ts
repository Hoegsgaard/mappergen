import { dirname, relative, sep } from 'node:path';

import type TypeScript from '@typescript/typescript6';

import type { AnalysisContext } from './context.js';
import { RUNTIME_ALIAS, type ContractImport } from './model.js';
import { hasModifier, isMapper, isTypeOnlyImport } from './syntax.js';

/** What generated code in one file has to import to reach other mappers. */
export interface FileNeeds {
	runtime: boolean;
	contracts: Map<string, ContractImport>;
}

export interface ResolvedDelegate {
	callee: string;
	signature: TypeScript.Signature;
}

export interface DelegateResolver {
	resolveDelegate(
		spec: string,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): ResolvedDelegate;
	needsFor(fileName: string): FileNeeds;
}

export function createDelegateResolver(
	ctx: AnalysisContext,
	mappedFiles: readonly TypeScript.SourceFile[],
): DelegateResolver {
	const { ts, checker, roots } = ctx;
	function fail(node: TypeScript.Node, message: string): never {
		return ctx.diagnostics.fail(node, message);
	}

	// A delegate may name any contract the build generates, so a delegating file does not
	// have to import one. Collected up front because the caller may be compiled first.
	const contractsByName = new Map<string, TypeScript.ClassDeclaration[]>();
	for (const file of mappedFiles) {
		for (const statement of file.statements) {
			if (!ts.isClassDeclaration(statement) || !statement.name || !isMapper(ts, statement))
				continue;
			const name = statement.name.text;
			contractsByName.set(name, [...(contractsByName.get(name) ?? []), statement]);
		}
	}

	const needs = new Map<string, FileNeeds>();
	function needsFor(fileName: string): FileNeeds {
		let entry = needs.get(fileName);
		if (!entry) {
			entry = { runtime: false, contracts: new Map() };
			needs.set(fileName, entry);
		}
		return entry;
	}

	/** Name a delegated contract in generated code, importing it into that file once. */
	function referenceContract(
		from: TypeScript.SourceFile,
		contract: TypeScript.ClassDeclaration,
		qualifier: string,
		exported: string,
	): string {
		// Module resolution substitutes the source extension, so the output one is emitted.
		const path = relative(dirname(from.fileName), contract.getSourceFile().fileName)
			.split(sep)
			.join('/')
			.replace(/\.tsx?$/, '.js')
			.replace(/\.mts$/, '.mjs')
			.replace(/\.cts$/, '.cjs');

		// Keyed by the qualifier: unique within the file, where a class name is not —
		// two files may export contracts of the same name, imported under local aliases.
		const alias = `__mappergenContract${qualifier}`;
		needsFor(from.fileName).contracts.set(qualifier, {
			alias,
			exported,
			specifier: JSON.stringify(path.startsWith('.') ? path : `./${path}`),
		});
		return alias;
	}

	function resolveDelegate(
		spec: string,
		method: TypeScript.MethodDeclaration,
		mapperClass: TypeScript.ClassDeclaration,
		file: TypeScript.SourceFile,
	): ResolvedDelegate {
		// `Contract.method` reaches another @mapper; a bare name stays local.
		const parts = spec.split('.');
		if (parts.length > 2 || parts.some((part) => !part))
			fail(
				method,
				`Delegate '${spec}' must name a mapping method, optionally qualified as Contract.method.`,
			);
		const [qualifier, memberName] =
			parts.length === 2 ? [parts[0], parts[1]] : [undefined, parts[0]];

		let owner: TypeScript.ClassDeclaration = mapperClass;
		// How generated code names the contract: the qualifier, or an injected alias.
		let reference = qualifier;
		if (qualifier && qualifier !== mapperClass.name?.text) {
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
						`Delegate '${spec}': '${qualifier}' must be an @mapper contract in scope or in the mapping project.`,
					);
				// Only a contract the build generates ever receives its marker.
				if (!roots.includes(declaration.getSourceFile().fileName))
					fail(
						method,
						`Delegate '${spec}': '${qualifier}' is not part of the mapping project, so it is never generated.`,
					);
				owner = declaration;
				// An erased import leaves nothing to call, so generate one instead.
				// The contract is imported under the name it exports, not a local alias.
				if (isTypeOnlyImport(ts, alias))
					reference = referenceContract(file, declaration, qualifier, symbol.name);
			} else {
				const candidates = contractsByName.get(qualifier) ?? [];
				if (candidates.length > 1)
					fail(
						method,
						`Delegate '${spec}': '${qualifier}' names more than one @mapper contract in the project (${candidates
							.map((candidate) => candidate.getSourceFile().fileName)
							.join(', ')}). Import the one you mean, or rename a contract.`,
					);
				const [found] = candidates;
				if (!found)
					fail(
						method,
						`Delegate '${spec}': '${qualifier}' must be an @mapper contract in scope or in the mapping project.`,
					);
				owner = found;
				// Looked up by name, so the qualifier is the exported name.
				reference = referenceContract(file, found, qualifier, qualifier);
			}
		}

		// Only abstract methods qualify; those are the ones the build generates.
		const delegate = owner.members.find(
			(m): m is TypeScript.MethodDeclaration =>
				ts.isMethodDeclaration(m) &&
				ts.isIdentifier(m.name) &&
				m.name.text === memberName &&
				hasModifier(ts, m, ts.SyntaxKind.AbstractKeyword),
		);
		if (!delegate) {
			const concrete = owner.members.some(
				(m) =>
					ts.isMethodDeclaration(m) &&
					ts.isIdentifier(m.name) &&
					m.name.text === memberName &&
					!!m.body,
			);
			fail(
				method,
				concrete
					? `Delegate '${spec}' is a concrete method; use @convert for handwritten conversions.`
					: `Delegate '${spec}' must be an abstract mapping method on ${owner === mapperClass ? 'the same contract' : `'${qualifier}'`}.`,
			);
		}
		if (
			hasModifier(ts, delegate, ts.SyntaxKind.ProtectedKeyword) ||
			hasModifier(ts, delegate, ts.SyntaxKind.PrivateKeyword)
		) {
			fail(
				method,
				`Delegate '${spec}' must be a public abstract mapping method on the same contract.`,
			);
		}

		const signature = checker.getSignatureFromDeclaration(delegate);
		if (!signature) fail(delegate, 'Unable to resolve delegate signature.');

		// Another contract is reached through its cached instance, not `this`.
		let receiver = 'this';
		if (owner !== mapperClass) {
			needsFor(file.fileName).runtime = true;
			receiver = `${RUNTIME_ALIAS}(${reference})`;
		}
		return { callee: `${receiver}.${memberName}`, signature };
	}

	return { resolveDelegate, needsFor };
}
