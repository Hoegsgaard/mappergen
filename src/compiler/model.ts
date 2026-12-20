import type { SourceMap } from 'magic-string';

/** The runtime import generated code uses to reach another mapper, aliased so it cannot collide with handwritten names. */
export const RUNTIME_ALIAS = '__mappergenGetMapper';

/** Rules collected from one mapping method's tags, keyed by target field. */
export interface FieldRule {
	map?: string;
	convert?: string;
	delegate?: string;
}

export type Empty = 'null' | 'undefined';

/** A generated value, independent of how it is printed. */
export type Expr =
	| { kind: 'source' }
	| { kind: 'access'; field: string }
	| { kind: 'item'; name: string }
	| { kind: 'literal'; text: Empty }
	| { kind: 'call'; callee: string; argument: Expr }
	| { kind: 'spread'; argument: Expr }
	| { kind: 'map'; argument: Expr; item: string; body: Expr }
	| { kind: 'coalesce'; argument: Expr; empty: Empty }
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
	| (MethodRange & { kind: 'list'; expression: Expr });

export interface MapperPlan {
	name: string;
	end: number;
	methods: MethodPlan[];
}

export interface ContractImport {
	alias: string;
	exported: string;
	specifier: string;
}

export interface FilePlan {
	fileName: string;
	text: string;
	mappers: MapperPlan[];
	needsRuntime: boolean;
	contracts: ContractImport[];
}

export interface GeneratedMapper {
	code: string;
	map: SourceMap;
}
