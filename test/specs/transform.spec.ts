import { describe, expect, it } from "@rstest/core";
import MagicString from "magic-string";
import remapping from "@jridgewell/remapping";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";

import { mangleCode } from "../../src/transform.ts";

import type { SourceMapInput } from "@jridgewell/remapping";

const PATTERN = /^[$_]/;
const MAP = { $x: "$a", _y: "$b" };

function mangle(code: string, scoped: string[] = []): string {
	return mangleCode(code, "test.ts", {
		pattern: PATTERN, map: MAP, scoped: new Set(scoped),
	}).code;
}

function mangleWithMap(code: string): ReturnType<typeof mangleCode> {
	return mangleCode(code, "test.ts", {
		pattern: PATTERN, map: MAP, sourceMap: true,
	});
}

/** Finds the position (1-based line, 0-based column) of the n-th `text`. */
function locate(
	code: string, text: string, n = 0
): { line: number, column: number } {
	let index = -1;
	for(let i = 0; i <= n; i++) index = code.indexOf(text, index + 1);
	const before = code.slice(0, index).split("\n");
	return { line: before.length, column: before[before.length - 1].length };
}

describe("mangleCode", () => {

	it("Renames properties consistently", () => {
		expect(mangle("class A { $x = 1; _y() { return this.$x; } }"))
			.toBe("class A { $a = 1; $b() { return this.$a; } }");
		expect(mangle("a[\"$x\"]; \"_y\" in a; a.$z;")).toBe("a[\"$a\"]; \"$b\" in a; a.$z;");
	});

	it("Expands shorthand properties", () => {
		expect(mangle("const o = { $x, z }; const { _y } = o;"))
			.toBe("const o = { $a: $x, z }; const { $b: _y } = o;");
	});

	it("Renames parameter properties together with their references", () => {
		expect(mangle("class A { constructor(private _y: number) { f(_y); } g() { return this._y; } }"))
			.toBe("class A { constructor(private $b: number) { f($b); } g() { return this.$b; } }");
	});

	it("Keeps members of namespace imports", () => {
		expect(mangle("import * as ns from \"m\"; ns.$x; a.$x;"))
			.toBe("import * as ns from \"m\"; ns.$x; a.$a;");
	});

	it("Renames members of namespaces", () => {
		const code = `
			namespace NS {
				export const $x = 1;
				export function _y(): number { return $x; }
				const o = { $x };
			}
			NS.$x; NS._y();
		`;
		expect(mangle(code, ["$x", "_y"])).toBe(`
			namespace NS {
				export const $a = 1;
				export function $b(): number { return $a; }
				const o = { $a };
			}
			NS.$a; NS.$b();
		`);
	});

	it("Keeps identifiers in namespaces that are not declared there", () => {
		// `$x` here refers to an outer variable.
		expect(mangle("namespace NS { f($x); const o = { $x }; }"))
			.toBe("namespace NS { f($x); const o = { $a: $x }; }");
	});

	it("Returns the code as is if nothing is changed", () => {
		const result = mangleWithMap("a.b;");
		expect(result.code).toBe("a.b;");
		expect(result.map).toBeUndefined();
	});

	it("Generates source maps with the original names", () => {
		const code = "class A {\n\t$x = 1;\n\tf() {\n\t\treturn { _y: this.$x };\n\t}\n}";
		const result = mangleWithMap(code);
		const trace = new TraceMap(result.map as SourceMapInput as never);
		for(const [mangled, original, n] of [["$a", "$x", 0], ["$b", "_y", 0], ["$a", "$x", 1]] as const) {
			const generated = locate(result.code, mangled, n);
			const pos = originalPositionFor(trace, generated);
			expect(pos).toMatchObject({ source: "test.ts", name: original, ...locate(code, original, n) });
		}
	});

	it("Can be chained with the source map of a previous transformation", () => {
		// Simulates a previous loader that prepends a line.
		const original = "const o = {\n\t$x: 1,\n};\n";
		const s = new MagicString(original);
		s.prepend("// header\n");
		const input = s.generateMap({ source: "original.ts", includeContent: true, hires: true });

		const result = mangleWithMap(s.toString());
		const maps = [result.map, input] as SourceMapInput[];
		const map = remapping(maps, () => null);
		const pos = originalPositionFor(new TraceMap(map as never), locate(result.code, "$a"));
		expect(pos).toMatchObject({ source: "original.ts", name: "$x", ...locate(original, "$x") });
	});
});
