import { describe, expect, it } from "@rstest/core";
import { experiments } from "@rspack/core";

import { mangleCode } from "../../src/transform.ts";

/**
 * A decorator that works in both the legacy and the standard modes.
 * It records the names it sees, and `watch` reads the property by name.
 */
const HELPERS = `
	const log = [];
	function dec(value, context) {
		const name = context && typeof context == "object" ?
			context.name : arguments[1];
		log.push(String(name));
	}
	function watch(prop) {
		return function(value, context) {
			const name = context && typeof context == "object" ?
				context.name : arguments[1];
			log.push(String(name) + "->" + prop);
		};
	}
`;

const CLASS = `
	class A {
		@dec $x = 1;
		@watch(/* @__KEY__ */ "$x") _read() { return this.$x; }
		@dec get $g() { return 2; }
		@dec static $s = 3;
		constructor() { this.$y = 4; }
		$y;
	}
	const a = new A();
	globalThis.result = {
		log, x: a.$x, read: a._read(), g: a.$g, s: A.$s, y: a.$y,
		keys: Object.keys(a).sort(),
	};
`;

const ACCESSOR = `
	class B {
		@dec accessor $acc = 5;
	}
	globalThis.result.acc = new B().$acc;
`;

const MAP = {
	$x: "$a", _read: "$b", $g: "$c", $s: "$d", $y: "$e", $acc: "$f",
};

type Mode = "legacy" | "2022-03" | "2023-11";

function run(mode: Mode): Record<string, unknown> {
	// `accessor` is not supported by legacy decorators.
	const source = HELPERS + CLASS + (mode == "legacy" ? "" : ACCESSOR);
	const { code } = mangleCode(source, "test.ts", {
		pattern: /^[$_]/,
		map: MAP,
	});
	const output = experiments.swc.transformSync(code, {
		filename: "test.ts",
		jsc: {
			parser: { syntax: "typescript", decorators: true },
			// Downlevel class fields to `_define_property()`
			target: "es2019",
			transform: mode == "legacy" ?
				{ legacyDecorator: true } :
				{ decoratorVersion: mode },
		},
	}).code;
	// eslint-disable-next-line no-new-func
	new Function(output)();
	type Result = Record<string, unknown>;
	return (globalThis as unknown as { result: Result }).result;
}

describe("Decorators", () => {

	for(const mode of ["legacy", "2022-03", "2023-11"] as const) {
		it(`Works with ${mode} decorators`, () => {
			const result = run(mode);
			expect(result).toMatchObject({
				x: 1, read: 1, g: 2, s: 3, y: 4,
				keys: ["$a", "$e"],
			});
			// Decorators see the mangled names, and so do the string arguments.
			expect(result.log).toEqual(expect.arrayContaining([
				"$a", "$b->$a", "$c", "$d",
			]));
		});
	}

	for(const mode of ["2022-03", "2023-11"] as const) {
		it(`Works with auto-accessors in ${mode} decorators`, () => {
			const result = run(mode);
			expect(result.acc).toBe(5);
			expect(result.log).toContain("$f");
		});
	}
});
