# Troubleshooting

Build errors MapperGen reports, and what to change. Every error carries the source
location of the mapper, method or rule that caused it.

| Error                                                       | What to do                                                                                                                                                                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **“has not been generated”**                                | Use the Vite/Vitest plugin, and check that the mapper file is included by the tsconfig MapperGen reads.                                                                                                                            |
| **Unmapped target field**                                   | Provide a same-name source field, `@map target = source`, or `@ignore target` for an optional target.                                                                                                                              |
| **Nothing maps … to …**                                     | The field cannot be copied and no method on this or any mapper has its types. Add a mapping method or converter for those types, or name one with `@map target = method(source)`. An `any` source needs a method taking `unknown`. |
| **Source path … is missing**                                | A segment of a nested source path names a field the type does not have. Check the spelling against the source type; anything the type has, such as `length` or `_count`, is a valid segment.                                       |
| **Is found in several places**                              | Two sources have the field: a flattened source (`@map . = user`) and the source itself, or two source parameters. Name the one you mean: `@map id = user.id` or `@map id = viewer.id`.                                             |
| **'.' names none of them**                                  | The method has several source parameters, so `.` is ambiguous. Write the parameter name instead: `@map actor = toActor(viewer)`.                                                                                                   |
| **Is not a mapping method on**                              | `@inverse` names a method that is missing, concrete or on another mapper. It has to be an abstract method of the same class.                                                                                                       |
| **An update method takes the target first**                 | A method returning `void` is an update method and needs at least two parameters: the target, then the source.                                                                                                                      |
| **Is never used**                                           | `@default` sits on a field whose source can never be empty. Remove the default, or make it a constant with `@map target = "value"` if the source is not wanted at all.                                                             |
| **Has no target value of the same name**                    | A value mapping method leaves a source value unmapped. Add `@map targetValue = sourceValue` for each value listed.                                                                                                                 |
| **Several methods map … to …**                              | More than one method fits the field equally well. Name the one you mean with `@map target = method(source)`, or give the methods distinct types.                                                                                   |
| **Target has nowhere to put a missing value**               | The source allows `null`/`undefined` but the target does not. Make the target optional, add `\| null`/`\| undefined`, or add a converter that supplies a fallback.                                                                 |
| **Must have an array source and an array target**           | Only one side of the mapping method is a collection. A list maps to a list; wrap it in an object to map it to one.                                                                                                                 |
| **Must be the same kind of collection**                     | An array, `Set`, `Map` or record only maps to one of its own kind, and a `Map`'s or record's keys have to carry over. Change the target, or convert the collection in a converter.                                                 |
| **Needs a discriminant**                                    | A union source's members share no field that each declares with a literal value of its own. Add one, such as `kind: 'circle'`, or map the union in a converter.                                                                    |
| **Member with … : nothing maps**                            | No method takes that member of the union. Add a mapping method for it, or name one with `@map value = method(.)`, where value is the member's discriminant.                                                                        |
| **Matches no public field**                                 | A constructor parameter has no target field of its name. Constructor arguments are matched to fields by name; give the class a constructor callable without arguments, or rename the parameter.                                    |
| **Is readonly and no constructor parameter is named**       | A `readonly` field can only be set through the constructor. Add it as a constructor parameter of the same name, or drop `readonly`.                                                                                                |
| **Cannot accept field … or its elements**                   | The mapping method matches neither the whole field nor one element of it. Check whether it takes `T` or `T[]`.                                                                                                                     |
| **A list mapping method maps elements, not fields**         | A list mapping method takes one rule, `@map . = method(.)`. Field rules belong on the method that maps one element.                                                                                                                |
| **Cannot be ignored**                                       | `@ignore` only fits a target that is fine without a value: optional, or a class field with an initializer. Otherwise map it.                                                                                                       |
| **Unknown tag … Did you mean**                              | A tag is spelled almost like `@map`, `@ignore` or `@mapper`. Fix the spelling, or rename the tag if it belongs to another tool.                                                                                                    |
| **@convert / @delegate was replaced by @map**               | Both tags became `@map target = method(source)`. The method decides the rest: abstract methods are generated, concrete ones are converters. On a list mapping method write `@map . = method(.)`.                                   |
| **Qualifier must be a `@mapper` class** / **more than one** | `Mapper` in `@map target = Mapper.method(source)` must carry `@mapper`, be included by the tsconfig MapperGen reads so it is generated too, and be unique there. Rename or import to disambiguate.                                 |
| **Includes no source files of its own**                     | The tsconfig only references other projects. Point `project` at the one that includes your source, such as `tsconfig.app.json`.                                                                                                    |
| **TS6133 on a mapper import**                               | The import is unused because the rule resolves the name on its own. Delete the import.                                                                                                                                             |
| **Has not been generated**                                  | The code ran without MapperGen in the build. Add the plugin for your bundler, run `mappergen --emit` after `tsc`, or start the process with `--import mappergen/register` (`-r` for ts-node-dev).                                  |
| **Has noEmit; point --project**                             | `mappergen --emit` was given a tsconfig that does not emit. Name the one your build compiles with, such as `tsconfig.build.json`.                                                                                                  |
| **Differs from the source used for generation**             | Another plugin changed the mapper file before MapperGen saw it. Move `mapperGen()` before other `enforce: 'pre'` plugins; plugins without `enforce` already run after it.                                                          |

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
Validation happens in memory and writes no source files. `mappergen --inspect` prints
the generated code when an error message is not enough.

## The editor shows nothing

The [editor plugin](editor-support.md) runs inside the TypeScript server the editor
uses. If no mapping errors or completions appear, the editor is running its own
TypeScript rather than the workspace's: in VS Code, run **TypeScript: Select
TypeScript Version** and choose the workspace version. The tsserver log, under
**TypeScript: Open TS Server log**, shows a `[mappergen]` line when the plugin loads
and when it skips a TypeScript older than 5.0.
