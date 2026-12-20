/** A mapper class whose abstract methods the build implements. */
export type MapperClass<T extends object> = abstract new () => T;

const instances = new WeakMap<object, object>();
const marker = Symbol.for('mappergen/generated');

/** Return the cached instance of a generated mapper. */
export function getMapper<T extends object>(mapper: MapperClass<T>): T {
	const descriptor = Object.getOwnPropertyDescriptor(mapper, marker);
	if (descriptor?.value !== true) {
		throw new Error(
			`MapperGen: ${mapper.name} has not been generated. Add the MapperGen plugin to the build that runs this code, or start Node with --import mappergen/register.`,
		);
	}

	const existing = instances.get(mapper);
	// The cache is heterogeneous, but each entry is created from its own constructor below.
	if (existing) return existing as T;

	// Abstract methods have been supplied by the compiler adapter before the marker is set.
	const ConcreteMapper = mapper as new () => T;
	const instance = new ConcreteMapper();
	instances.set(mapper, instance);

	return instance;
}
