import type TypeScript from '@typescript/typescript6';

import type { AnalysisContext } from './context.js';
import type { ImportBinding } from './model.js';
import { hasModifier, isTypeOnlyImport } from './syntax.js';

/** A constructor parameter, filled from the target field of the same name. */
export interface ConstructorParameter {
	name: string;
	optional: boolean;
}

export interface ClassTarget {
	/** The expression generated code constructs. */
	construct: string;
	parameters: ConstructorParameter[];
}

export interface TargetAnalysis {
	/** A concrete object shape: an object type, or an intersection of them. */
	isShape(type: TypeScript.Type): boolean;
	/** The properties of a concrete object type, or a failure for anything else. */
	getObjectProperties(
		type: TypeScript.Type,
		node: TypeScript.Node,
		label: string,
	): TypeScript.Symbol[];
	/** How to construct a class target, or undefined for a plain object target. */
	classConstructor(
		target: TypeScript.Type,
		method: TypeScript.MethodDeclaration,
	): ClassTarget | undefined;
	/** The public data fields a mapping must fill. */
	targetFields(
		target: TypeScript.Type,
		method: TypeScript.Node,
		isClass: boolean,
	): TypeScript.Symbol[];
	/** A field only a constructor can set. */
	isReadonly(property: TypeScript.Symbol): boolean;
}

export function createTargetAnalysis(ctx: AnalysisContext): TargetAnalysis {
	const { ts, checker, types } = ctx;
	function fail(node: TypeScript.Node, message: string): never {
		return ctx.diagnostics.fail(node, message);
	}

	/** A concrete object shape: an object type, or an intersection of them. */
	function isShape(type: TypeScript.Type): boolean {
		if (type.isIntersection()) return type.types.every(isShape);
		return !(
			types.isUnsupportedType(type) ||
			type.isUnion() ||
			checker.isArrayType(type) ||
			checker.isTupleType(type) ||
			!(type.flags & ts.TypeFlags.Object) ||
			checker.getIndexInfosOfType(type).length ||
			checker.getSignaturesOfType(type, ts.SignatureKind.Call).length
		);
	}

	function getObjectProperties(
		type: TypeScript.Type,
		node: TypeScript.Node,
		label: string,
	): TypeScript.Symbol[] {
		if (!isShape(type)) {
			fail(
				node,
				`${label} must be a concrete object shape or an array; unions, tuples, index signatures and call signatures are unsupported.`,
			);
		}
		return checker.getPropertiesOfType(type);
	}

	function classConstructor(
		target: TypeScript.Type,
		method: TypeScript.MethodDeclaration,
	): ClassTarget | undefined {
		if (!(target.symbol?.flags & ts.SymbolFlags.Class)) return undefined;

		const declaration = target.symbol.declarations?.find(ts.isClassDeclaration);
		if (!declaration || hasModifier(ts, declaration, ts.SyntaxKind.AbstractKeyword)) {
			fail(
				method,
				'Class targets must be concrete classes with a public constructor callable without arguments.',
			);
		}

		// A type alias has no runtime constructor. Require the class's value name explicitly.
		const returnType = method.type;
		if (!returnType || !ts.isTypeReferenceNode(returnType)) {
			fail(method, 'Use a runtime class reference as the return type for a class target.');
		}
		const reference = checker.getSymbolAtLocation(returnType.typeName);
		const resolved =
			reference &&
			(reference.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(reference) : reference);
		if (resolved !== target.symbol) {
			fail(method, 'Class targets must use the class name, not a type alias, as the return type.');
		}

		let rootName: TypeScript.EntityName = returnType.typeName;
		while (ts.isQualifiedName(rootName)) rootName = rootName.left;
		const rootSymbol = checker.getSymbolAtLocation(rootName);
		// An erased import leaves nothing to construct, so generate a value import of the same binding.
		const root = isTypeOnlyImport(ts, rootSymbol)
			? importTarget(method.getSourceFile(), rootSymbol, rootName.text)
			: rootName.text;
		if (root === undefined) {
			fail(
				method,
				'Class targets need a runtime import. Replace import type with a regular import.',
			);
		}

		// The final compiler pass also checks constructor visibility and runtime name resolution.
		const construct = root + returnType.getText().slice(rootName.text.length);
		const constructorType = checker.getTypeOfSymbolAtLocation(target.symbol, declaration);
		const constructors = checker.getSignaturesOfType(constructorType, ts.SignatureKind.Construct);
		const isOptional = (parameter: TypeScript.Symbol): boolean => {
			const node = parameter.valueDeclaration;
			return (
				Boolean(parameter.flags & ts.SymbolFlags.Optional) ||
				(node !== undefined &&
					ts.isParameter(node) &&
					Boolean(node.initializer || node.questionToken || node.dotDotDotToken))
			);
		};
		if (constructors.some((signature) => signature.parameters.every(isOptional)))
			return { construct, parameters: [] };

		// Arguments are matched to fields by name, so there has to be one list of them.
		const [signature, overload] = constructors;
		if (!signature || overload)
			fail(
				method,
				'Class targets with overloaded constructors need one callable without arguments.',
			);
		const parameters = signature.parameters.map((parameter) => {
			const node = parameter.valueDeclaration;
			if (node && ts.isParameter(node) && node.dotDotDotToken)
				fail(method, `Constructor parameter '${parameter.name}' is a rest parameter.`);
			return { name: parameter.name, optional: isOptional(parameter) };
		});
		return { construct, parameters };
	}

	/** Import the class behind a type-only import under an alias; undefined for an import shape with no value form. */
	function importTarget(
		file: TypeScript.SourceFile,
		symbol: TypeScript.Symbol | undefined,
		local: string,
	): string | undefined {
		const declaration = symbol?.declarations?.[0];
		if (!declaration) return undefined;
		let source: TypeScript.Node | undefined;
		let binding: ImportBinding | undefined;
		if (ts.isImportSpecifier(declaration)) {
			source = declaration.parent.parent.parent;
			binding = { kind: 'named', exported: (declaration.propertyName ?? declaration.name).text };
		} else if (ts.isImportClause(declaration)) {
			source = declaration.parent;
			binding = { kind: 'default' };
		} else if (ts.isNamespaceImport(declaration)) {
			source = declaration.parent.parent;
			binding = { kind: 'namespace' };
		}
		if (
			!source ||
			!binding ||
			!ts.isImportDeclaration(source) ||
			!ts.isStringLiteral(source.moduleSpecifier)
		)
			return undefined;
		return ctx.imports.add(
			file.fileName,
			`__mappergenTarget${local}`,
			source.moduleSpecifier.text,
			binding,
		);
	}

	function targetFields(
		target: TypeScript.Type,
		method: TypeScript.Node,
		isClass: boolean,
	): TypeScript.Symbol[] {
		return getObjectProperties(target, method, 'Target').filter((property) => {
			const declarations = property.declarations ?? [];
			const behavior = declarations.some(
				(node) =>
					ts.isMethodSignature(node) ||
					ts.isMethodDeclaration(node) ||
					ts.isGetAccessorDeclaration(node) ||
					ts.isSetAccessorDeclaration(node),
			);
			const internal = declarations.some(
				(node) =>
					hasModifier(ts, node, ts.SyntaxKind.PrivateKeyword) ||
					hasModifier(ts, node, ts.SyntaxKind.ProtectedKeyword) ||
					(ts.isPropertyDeclaration(node) && ts.isPrivateIdentifier(node.name)),
			);

			// Class behavior and internal state belong to the constructor/prototype, not the input.
			if (isClass && (behavior || internal)) return false;
			if (behavior || internal || property.name.startsWith('__@')) {
				fail(method, `Target '${property.name}' is not a supported public data field.`);
			}
			return true;
		});
	}

	function isReadonly(property: TypeScript.Symbol): boolean {
		return (property.declarations ?? []).some((node) =>
			hasModifier(ts, node, ts.SyntaxKind.ReadonlyKeyword),
		);
	}

	return { isShape, getObjectProperties, classConstructor, targetFields, isReadonly };
}
