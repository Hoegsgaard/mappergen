// The TS:ED decorators the example uses, as the packages declare them. Not part of the
// example: in a real project the packages are installed.
declare module '@tsed/schema' {
	export function Property(type?: unknown): PropertyDecorator;
	export function Required(): PropertyDecorator;
	export function Enum(...values: unknown[]): PropertyDecorator;
	export function Integer(): PropertyDecorator;
	export function Example(value: unknown): PropertyDecorator;
	export function Get(path?: string): MethodDecorator;
	export function Post(path?: string): MethodDecorator;
	export function Returns(
		status: number,
		model?: unknown,
	): MethodDecorator & { Of(model: unknown): MethodDecorator };
}

declare module '@tsed/di' {
	export function Injectable(): ClassDecorator;
	export function Inject(): PropertyDecorator & ParameterDecorator;
}

declare module '@tsed/common' {
	export function Controller(path: string): ClassDecorator;
	export function PathParams(name: string): ParameterDecorator;
	export function BodyParams(): ParameterDecorator;
}
