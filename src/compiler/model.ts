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
	| {
			kind: 'map';
			target: Operand;
			source: Operand;
			via?: MethodRef;
			/** The arguments after `source`, when the method takes several; empty when it takes none. */
			arguments?: Path[];
	  }
	| { kind: 'default'; target: Path; value: string }
	| { kind: 'ignore'; target: Path }
	/** `@ignore *`: every target that can do without a value and has no source is left out. */
	| { kind: 'ignoreUnmapped' }
	/** `@inverse method`: the named method's renames, read the other way. */
	| { kind: 'inverse'; method: string }
	/** `@patch`: an update leaves a target alone when its source is undefined. */
	| { kind: 'patch' };

export type Empty = 'null' | 'undefined';

/** The shapes a collection of values comes in; a tuple is not one, each position having its own type. */
export type CollectionKind = 'array' | 'set' | 'map' | 'record';

/** A generated value, independent of how it is printed. */
export type Expr =
	| { kind: 'source' }
	/** One of several source parameters, by its own name. */
	| { kind: 'param'; name: string }
	| { kind: 'access'; field: string; from?: Expr; optional?: boolean }
	| { kind: 'item'; name: string }
	| { kind: 'literal'; text: string }
	| { kind: 'call'; callee: string; arguments: Expr[] }
	/** The collection as a new instance of its kind. */
	| { kind: 'copy'; of: CollectionKind; argument: Expr }
	/** A new collection of the same kind, each value made by `body` from `item`. */
	| { kind: 'map'; of: CollectionKind; argument: Expr; item: string; body: Expr }
	| { kind: 'index'; from: Expr; index: number }
	| { kind: 'tuple'; elements: Expr[] }
	/** A nested target built from rules on its fields; in an update, one that is already there is filled in place. */
	| { kind: 'object'; fields: FieldPlan[]; update?: boolean }
	| { kind: 'coalesce'; argument: Expr; fallback: Expr }
	| { kind: 'ifPresent'; test: Expr; then: Expr; otherwise: Expr }
	| { kind: 'ifAbsent'; test: Expr; then: Expr; otherwise: Expr };

/** The condition under which an optional target field is emitted at all. */
export type Guard =
	| { kind: 'present'; argument: Expr }
	| { kind: 'defined'; argument: Expr }
	| { kind: 'has'; field: string; from?: Expr };

export interface FieldPlan {
	target: string;
	expression: Expr;
	guard?: Guard;
	/** A value computed once before the field is set, which `expression` and `guard` then read. */
	bind?: { name: string; value: Expr };
	/** In a patch, the field is only touched when this value is not undefined. */
	when?: Expr;
}

interface MethodRange {
	declaration: string;
	start: number;
	end: number;
}

export type MethodPlan =
	| (MethodRange & {
			kind: 'object';
			construct?: string;
			/** Constructor arguments in order, for a class whose constructor takes the fields. */
			args?: FieldPlan[];
			update?: boolean;
			fields: FieldPlan[];
	  })
	| (MethodRange & { kind: 'list'; expression: Expr; update?: boolean })
	/** A union source: each member goes to the method for it, chosen on the discriminant. */
	| (MethodRange & {
			kind: 'switch';
			discriminant: string;
			cases: { value: string; expression: Expr }[];
	  })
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
