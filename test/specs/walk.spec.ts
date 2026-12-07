import { describe, expect, it } from "@rstest/core";

import { findExports, findSites } from "../../src/walk.ts";

const PATTERN = /^[$_]/;

function sites(code: string, allStrings = false): string[] {
	return findSites(code, "test.ts", PATTERN, allStrings).map(s => `${s.kind}:${code.slice(s.start, s.end)}`);
}

describe("findSites", () => {

	it("Finds property accesses and declarations", () => {
		expect(sites("class A { $x = 1; _y() {} get $z() { return this.$x; } set $z(v) {} }")).toEqual([
			"decl:$x", "decl:_y", "decl:$z", "access:$x", "decl:$z",
		]);
		expect(sites("const a = { $x: 1, y: 2 }; a.$x; a?.$x; a.y;")).toEqual([
			"decl:$x", "access:$x", "access:$x",
		]);
		expect(sites("enum E { $a, b } E.$a;")).toEqual(["decl:$a", "access:$a"]);
	});

	it("Finds shorthand properties and binding patterns", () => {
		expect(sites("const o = { $x };")).toEqual(["shorthand:$x"]);
		expect(sites("const { $x, $y: y, z } = o;")).toEqual(["shorthand:$x", "binding:$y"]);
		expect(sites("function f({ $x = 1 }) {}")).toEqual(["shorthand:$x"]);
	});

	it("Finds string literals used as property names", () => {
		expect(sites("a[\"$x\"]; a['_y']; a[`$z`]; a[k];")).toEqual([
			"string:$x", "string:_y", "string:$z",
		]);
		expect(sites("if(\"$x\" in a) {}")).toEqual(["string:$x"]);
		// Other strings are ignored unless requested.
		expect(sites("f(\"$x\");")).toEqual([]);
		expect(sites("f(\"$x\");", true)).toEqual(["string:$x"]);
	});

	it("Marks type-only sites", () => {
		expect(sites("interface I { $x: number; $f(): void; }")).toEqual(["type:$x", "type:$f"]);
		expect(sites("type T = { $x: number };")).toEqual(["type:$x"]);
		expect(sites("declare class C { $x: number; }")).toEqual(["type:$x"]);
		expect(sites("let a: { $x: number } = { $x: 1 };")).toEqual(["type:$x", "decl:$x"]);
	});

	it("Handles parameter properties", () => {
		const code = "class A { constructor(private readonly _a: number, " +
			"b: number, _c: number) { f(_a, this._a, _c); } }";
		expect(sites(code)).toEqual([
			"param:_a", "outer:_c", "param:_a", "access:_a",
		]);
	});

	it("Does not rename members of namespace imports", () => {
		expect(sites("import * as ns from \"x\"; ns.$a; other.$a;"))
			.toEqual(["namespace:$a", "access:$a"]);
	});

	it("Finds identifiers in namespaces and declarations outside", () => {
		const code = "import { $i } from \"m\"; const $o = 1; " +
			"namespace NS { export const $m = $o; f($m); }";
		const result = findSites(code, "test.ts", PATTERN)
			.map(s => `${s.kind}:${s.name}:${s.inNamespace}:${s.declaration}`);
		expect(result).toEqual([
			"outer:$i:false:true",
			"outer:$o:false:true",
			"scoped:$m:true:true",
			"scoped:$o:true:false",
			"scoped:$m:true:false",
		]);
	});

	it("Marks declarations visible in other files as global", () => {
		function globals(code: string, fileName = "test.ts"): string[] {
			return findSites(code, fileName, PATTERN)
				.filter(s => s.global).map(s => s.name);
		}
		// Modules
		expect(globals("export {}; const $a = 1; function f($b) {}")).toEqual([]);
		expect(globals("import x from \"x\"; const $a = 1;")).toEqual([]);
		// Scripts
		expect(globals("const $a = 1; function f($b) {}"))
			.toEqual(["$a", "$b"]);
		// Ambient declarations
		expect(globals("export {}; declare global { const $a: number; }"))
			.toEqual(["$a"]);
		expect(globals("declare const $a: number;", "types.d.ts"))
			.toEqual(["$a"]);
	});

	it("Finds decorated members", () => {
		const code = "class A { @dec $x = 1; @watch(\"$x\") _f() {} " +
			"@watch(/* @__KEY__ */ \"$x\") _g() {} @a.$b accessor $c = 1; }";
		// String arguments of decorators need annotations, too.
		expect(sites(code)).toEqual([
			"decl:$x", "decl:_f", "decl:_g", "string:$x", "decl:$c", "access:$b",
		]);
	});

	it("Finds strings annotated as keys", () => {
		const code = "f(/* @__KEY__ */ \"$x\", /* #__KEY__ */ '_y', \"$z\"); " +
			"a[/* @__KEY__ */ \"$w\"];";
		expect(sites(code)).toEqual(["string:$x", "string:_y", "string:$w"]);
	});

	it("Ignores private and computed names", () => {
		expect(sites("class A { #$x = 1; [$y] = 2; f() { this.#$x; } }")).toEqual([]);
	});
});

describe("findExports", () => {

	it("Finds exports of modules but not namespaces", () => {
		const code = `
			export const $a = 1, { $b } = o;
			export function $c() {}
			export class $d {}
			export { x as $e };
			const $f = 1;
			export namespace NS {
				export const $g = 1;
				const $h = 2;
				export namespace Inner { export function $i() {} }
			}
			namespace A.B { export let $j; }
		`;
		expect(findExports(code, "test.ts").sort())
			.toEqual(["$a", "$b", "$c", "$d", "$e", "NS"]);
	});
});
