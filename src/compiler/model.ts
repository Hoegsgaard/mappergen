import type { SourceMap } from 'magic-string';

/** The runtime import generated code uses to reach another mapper, aliased so it cannot collide with handwritten names. */
export const RUNTIME_ALIAS = '__mappergenGetMapper';

/** A dotted path into a value. Empty is `.`, the whole value. */
export type Path = readonly string[];

/** A method named in a rule: on this mapper, or qualified with another mapper's name. */
export interface MethodRef {
	mapper?: string;
	method: string;
}

/** One side of a rule: a path into a value, or a literal written as JavaScript source. */
export type Operand = { kind: 'path'; path: Path } | { kind: 'literal'; text: string };

/** One parsed `@map`, `@default` or `@ignore` tag. */
export type Rule =
	| { kind: 'map'; target: Operand; source: Operand; via?: MethodRef }
	| { kind: 'default'; target: Path; value: string }
	| { kind: 'ignore'; target: Path };

export type Empty = 'null' | 'undefined';

/** A generated value, independent of how it is printed. */
export type Expr =
	| { kind: 'source' }
	| { kind: 'access'; field: string; from?: Expr; optional?: boolean }
	| { kind: 'item'; name: string }
	| { kind: 'literal'; text: string }
	| { kind: 'call'; callee: string; argument: Expr }
	| { kind: 'spread'; argument: Expr }
	| { kind: 'map'; argument: Expr; item: string; body: Expr }
	| { kind: 'coalesce'; argument: Expr; fallback: string }
	| { kind: 'ifPresent'; test: Expr; then: Expr; otherwise: Expr }
	| { kind: 'ifAbsent'; test: Expr; then: Expr; otherwise: Expr };

/** The condition under which an optional target field is emitted at all. */
export type Guard =
	| { kind: 'present'; argument: Expr }
	| { kind: 'defined'; argument: Expr }
	| { kind: 'has'; field: string };

export interface FieldPlan {
	target: string;
	expression: Expr;
	guard?: Guard;
}

interface MethodRange {
	declaration: string;
	start: number;
	end: number;
}

export type MethodPlan =
	| (MethodRange & { kind: 'object'; construct?: string; fields: FieldPlan[] })
	| (MethodRange & { kind: 'list'; expression: Expr })
	| (MethodRange & { kind: 'values'; entries: [source: string, target: string][] });

export interface MapperPlan {
	name: string;
	end: number;
	methods: MethodPlan[];
}

export type ImportBinding =
	{ kind: 'named'; exported: string } | { kind: 'default' } | { kind: 'namespace' };

/** A value import generated code adds to a file, under an alias that cannot collide with handwritten names. */
export interface ImportPlan {
	alias: string;
	specifier: string;
	binding: ImportBinding;
}

export interface FilePlan {
	fileName: string;
	text: string;
	mappers: MapperPlan[];
	imports: ImportPlan[];
}

export interface GeneratedMapper {
	code: string;
	map: SourceMap;
}
