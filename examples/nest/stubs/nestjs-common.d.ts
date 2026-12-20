// The @nestjs/common decorators the example uses, as the package declares them. Not part
// of the example: in a real project the package is installed.
declare module '@nestjs/common' {
	export function Injectable(): ClassDecorator;
	export function Controller(prefix?: string): ClassDecorator;
	export function Module(metadata: {
		controllers?: unknown[];
		providers?: unknown[];
		exports?: unknown[];
	}): ClassDecorator;
	export function Get(path?: string): MethodDecorator;
	export function Patch(path?: string): MethodDecorator;
	export function Param(name: string): ParameterDecorator;
	export function Body(): ParameterDecorator;
	export class NotFoundException extends Error {}
}
