# Editor support

MapperGen ships a TypeScript language service plugin. With it, the editor shows mapping
errors as you type, completes field and method names inside rule tags, and renames a
property inside the rules that name it. Nothing is generated or written; the plugin
runs the same analysis the build runs, on the program the editor already holds.

## Setup

Add the plugin to the `compilerOptions` of the tsconfig the editor uses:

```json
{
	"compilerOptions": {
		"plugins": [{ "name": "mappergen/language-service" }]
	}
}
```

The plugin runs inside the editor's TypeScript server, so the editor has to use the
workspace's TypeScript rather than its own bundled copy. In VS Code, open a `.ts` file,
run **TypeScript: Select TypeScript Version** from the command palette and pick **Use
Workspace Version**; the `typescript.tsdk` setting pins it for the project. Other
editors that run `tsserver` from `node_modules` load the plugin the same way. The
plugin works with TypeScript 5.0 or later in the editor; the build still needs
TypeScript 6.0.2 or later.

## What it does

- **Errors at the rule.** Every error the build would report appears in the editor,
  on the `@map` line it is about or on the method, with the same message as the build
  and `mappergen` as the source. A target without a source, a misspelled field, two
  methods that both fit: all without running anything.
- **Completion inside rules.** After `@map`, `@ignore` or `@default`, the target's
  fields, and after a dot in a target path, the fields of that nested target. In a
  rule on the mapper, the fields of every mapping method's target and sources. After
  `=`, the source's fields, the mapper's methods and the other mappers; inside a
  method's parentheses, and again after each comma, the source's fields;
  after a dot, the fields of the nested object or the parameter, or the mapping methods
  of the other mapper; inside `method(`, the source's fields again. After `@inverse`,
  the sibling mapping methods. With several source parameters, the parameter names
  come first.
- **Rename.** Renaming a property on a source or target type also rewrites the rules
  that spell it, including nested source paths such as `address.city`. Starting the
  rename from inside a rule renames the property itself and every rule naming it.
- **Quick fixes.** On an unmapped target, ignore it; on a rule without effect, remove
  it; on a misspelled tag, correct it; on a field nothing maps, add the converter the
  message suggests as a stub to fill in; on a converter nothing uses, remove it.

## What it does not do

The plugin checks the mapping; it does not typecheck the generated code, which the
build does. Completion and rename cover the names a rule can hold: fields, methods and
mappers. Constants and `@default` values are typed by hand. The analysis runs once per
change to the program and is shared by every open mapper file, so a large project
costs what one build-time validation costs.
