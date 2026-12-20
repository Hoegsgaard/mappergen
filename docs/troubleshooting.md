# Troubleshooting

Build errors MapperGen reports, and what to change. Every error carries the source
location of the mapper, method or rule that caused it.

| Error                                                       | What to do                                                                                                                                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **“has not been generated”**                                | Use the Vite/Vitest plugin, and check that the mapper file is included by the tsconfig MapperGen reads.                                                                                            |
| **Unmapped target field**                                   | Provide a same-name source field, `@map target = source`, or `@ignore target` for an optional target.                                                                                              |
| **Incompatible field type**                                 | The underlying types differ. Add a typed converter and `@map target = converter(source)`.                                                                                                          |
| **Target has nowhere to put a missing value**               | The source allows `null`/`undefined` but the target does not. Make the target optional, add `\| null`/`\| undefined`, or add a converter that supplies a fallback.                                 |
| **Needs an explicit rule**                                  | The field is a nested object, an array of objects, or a collection MapperGen does not copy. Add `@map target = method(source)` naming a mapping method or a converter.                             |
| **Must have an array source and an array target**           | Only one side of the mapping method is an array. A list maps to a list; wrap it in an object to map it to one.                                                                                     |
| **Cannot accept field … or its elements**                   | The mapping method matches neither the whole field nor one element of it. Check whether it takes `T` or `T[]`.                                                                                     |
| **A list mapping method maps elements, not fields**         | A list mapping method takes one rule, `@map . = method(.)`. Field rules belong on the method that maps one element.                                                                                |
| **Cannot be ignored**                                       | `@ignore` only fits a target that is fine without a value: optional, or a class field with an initializer. Otherwise map it.                                                                       |
| **Unknown tag … Did you mean**                              | A tag is spelled almost like `@map`, `@ignore` or `@mapper`. Fix the spelling, or rename the tag if it belongs to another tool.                                                                    |
| **@convert / @delegate was replaced by @map**               | Both tags became `@map target = method(source)`. The method decides the rest: abstract methods are generated, concrete ones are converters. On a list mapping method write `@map . = method(.)`.   |
| **Qualifier must be a `@mapper` class** / **more than one** | `Mapper` in `@map target = Mapper.method(source)` must carry `@mapper`, be included by the tsconfig MapperGen reads so it is generated too, and be unique there. Rename or import to disambiguate. |
| **Includes no source files of its own**                     | The tsconfig only references other projects. Point `project` at the one that includes your source, such as `tsconfig.app.json`.                                                                    |
| **TS6133 on a mapper import**                               | The import is unused because the rule resolves the name on its own. Delete the import.                                                                                                             |

All errors found in a build are reported together, one line per error, so several
fields or methods can be fixed in one pass. Because mapping methods call each other,
fixing a nested mapping can still reveal a new error in its caller, or the other way
round.

## Debugging generated code

Source maps preserve handwritten converter locations, and generated method bodies
map back to their abstract declarations. Enable source maps in production builds and
use Node's `--enable-source-maps` to resolve those locations in stack traces.

To check mappings without running a build:

```sh
npx mappergen --validate
```

Run this before your normal `tsc --noEmit` check. TypeScript alone sees the abstract
mappers; it does not generate or validate the missing method implementations.
Validation happens in memory and writes no source files.
