# Rsbuild-Plugin-Mangle-Props

Mangle property names consistently across all chunks and workers for [Rsbuild](https://rsbuild.rs/).

## Why

Minifiers such as SWC and Terser can mangle property names,
but they do so one output file at a time.
As soon as a property is used across chunks (or between the main thread and a worker),
each file gets a different name and the app breaks.
Class fields transpiled into helper calls like `_define_property(this, "$x", ...)` break it even within a single file.

This plugin takes a different approach:

1. It scans all your sources once (with the TypeScript parser, no type checking) and builds a global map from property names to short names.
2. A loader renames the properties in each module **before** TypeScript is transpiled,
   so class fields, parameter properties, object literals and destructuring are all handled consistently.
3. After the build, it checks that no original name survives in the output.

Only your own sources are touched; dependencies are never mangled.

## Installation

```bash
pnpm add -D @mutsuntsai/rsbuild-plugin-mangle-props
```

Peer dependencies: [@rsbuild/core](https://www.npmjs.com/package/@rsbuild/core) v2, [typescript](https://www.npmjs.com/package/typescript) (for parsing),
and optionally [@vue/compiler-sfc](https://www.npmjs.com/package/@vue/compiler-sfc) if you have Vue SFCs.

## Usage

```ts
import { defineConfig } from "@rsbuild/core";
import { pluginMangleProps } from "@mutsuntsai/rsbuild-plugin-mangle-props";

export default defineConfig({
	plugins: [
		pluginMangleProps({
			sources: ["src"],
			pattern: /^[$_]/,
		}),
	],
});
```

By convention, name the properties to be mangled with a prefix (`$` or `_` by default):

```ts
class Point {
	private _x = 0;
	public $move(dx: number): void { this._x += dx; }
}
```

## How names are chosen

A property name matching `pattern` is mangled unless it is:

- a "dunder" name (starting with `__`);
- in `reserved`, or used in the directories of `reserveFrom`;
- exported by a module (modules can be imported as namespace objects, and Rspack mangles exports by itself anyway);
- used as a property name or a string in the scanned packages (see `packages`, and [Using types for dependencies](#using-types-for-dependencies)) or in HTML files in the sources;
- declared in a TypeScript namespace and also declared as a variable, function etc. outside of namespaces in the same file or globally (see below).

Members of TypeScript namespaces are compiled into property assignments using the names of the declarations,
so their declarations and the references to them inside namespaces are renamed together with the properties.
Since the plugin doesn't analyze scopes, a name is considered ambiguous (and is not mangled)
if it is also declared outside of namespaces in the same file, or globally (in a script that is not a module, or in an ambient declaration),
in which case an identifier inside a namespace might refer to the outer one.
Local declarations in other modules don't matter.

These rules are conservative: when in doubt, a name is left as is.
Use the `report` option to see which names are mangled or skipped, and why.

Mangled names always start with `$` (`$a`, `$b`, ...),
so they never collide with ordinary property names.
More frequent names get shorter names.

## Using types for dependencies

By default, any name used as a property name or a string in `packages` is not mangled,
since without type information, the plugin cannot tell whether `a._x` in your code is your own property or that of a package.
This is quite conservative, as packages like Vue and Pixi.js have lots of internal members with such names.

Given the `tsconfig` files of your sources, the plugin uses the TypeScript type checker to find out.
A name used in the packages is mangled anyway, unless a property with that name in your code:

- accesses a member declared in a package (`thing._x`, `thing["_x"]`, `const { _x } = thing`);
- overrides or implements a member of a base class or an interface from a package;
- is in an object literal contextually typed by a type from a package;
- belongs to a value passed to, or assigned as, a type from a package having a member with the name;
- is accessed on a value of type `any` or of an unknown type;
- is used in a file not covered by the tsconfig files (such as Vue SFCs).

```ts
pluginMangleProps({
	tsconfig: ["src/tsconfig.json"], // project references are followed
}),
```

This takes a few seconds for creating the TypeScript programs at the start of the build.
Since such names still appear in the output of the packages, they are excluded from the verification after the build.
They are marked with `typed: true` in the report.

## Decorators

Decorated members are supported, with both legacy (`experimentalDecorators`) and standard decorators (including `accessor`).
Since properties are renamed before the decorators are transpiled,
the generated code (such as `__decorate([...], A.prototype, "$x")` or `context.name`) uses the mangled names consistently.
This is something that minifiers can hardly do, as they only see the transpiled code.

## Strings as property names

Strings are left as is, except for `obj["$x"]` and `"$x" in obj`.
To mark a string as a property name, annotate it with `/* @__KEY__ */` (the same as esbuild):

```ts
Object.defineProperty(obj, /* @__KEY__ */ "$x", { value: 1 });
```

This includes decorators that refer to other members by name:

```ts
class A {
	public $value = 0;

	@watch(/* @__KEY__ */ "$value") // renamed together with the property
	protected _onChange(): void { /* ... */ }
}
```

Without the annotation, the verification after the build cannot catch such strings,
so remember to annotate them.

## Limitations

The following are not supported, since the plugin works without type information:

- Accessing properties by computed names (`obj[key]` with a variable `key`, or names built from strings such as `"_" + context.name` in decorators), or with `Object.keys()`, `JSON.stringify()` etc. if the names matter.
- Members of namespace imports (`import * as ns`) are never renamed, which is the correct behavior for exports.
- Code outside of `sources` accessing the properties (for example, end-to-end tests using `page.evaluate()`): add their directories to `reserveFrom`.
- Data persisted with mangled property names (e.g. in `localStorage`) may not be readable by a later build, since the map may change.

Most problems of this kind are caught by the verification after the build.
For the rest, see [Debugging](#debugging).

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `sources` | `string[]` | `["src"]` | Directories containing the source code to be mangled. |
| `pattern` | `RegExp` | `/^[$_]/` | Property names to be mangled. |
| `reserved` | `string[]` | | Additional names that should not be mangled. |
| `reserveFrom` | `string[]` | | Directories whose property names should not be mangled, such as E2E tests. |
| `packages` | `string[]` | `dependencies` in `package.json` | Packages (and their dependencies) to be scanned for names to be reserved. `@swc/helpers` is always included. |
| `tsconfig` | `string \| string[]` | | tsconfig files of the sources, for telling apart properties from those of `packages` with types; see below. |
| `debug` | `boolean \| string` | `false` | Generates readable names; see below. |
| `verify` | `boolean` | `true` | Checks that no original name survives in the output. |
| `report` | `string` | | Writes a JSON report of the mangling to this path. |
| `productionOnly` | `boolean` | `true` | Only enable the plugin in production mode. |

The scanning results of `packages` are cached in the cache directory of Rsbuild.
When `performance.buildCache` is enabled, the cache is invalidated whenever the map changes.

## Source maps

The loader generates source maps and chains them with those from previous loaders (such as the script blocks of Vue SFCs).
The original property names are kept in the `names` field of the source maps,
so the browser DevTools can show them.

## Debugging

If something breaks after mangling, set `debug: true`.
Like the `debug` option of Terser's property mangling, `$foo` then becomes `_$$foo$_` instead of a short name.
The names still differ from the original ones, so the problem can still be reproduced,
but you can tell which property is involved from the error message or the output.

You can also give a string, for example `debug: "x"`, which produces `_$$foo$x_`.
Changing the string between builds helps finding code that depends on specific names.
