import { describe, expect, it } from "@rstest/core";

import { findSurvivors } from "../../src/verify.ts";

const PATTERN = /^[$_]/;
const MAP = { $x: "$a", _ref: "$b" };

describe("findSurvivors", () => {

	it("Reports original names used as properties", () => {
		const code = "var a = 1;\nfoo.$x = a; foo.$x++; foo.$y = 2;";
		expect(findSurvivors(code, "out.js", PATTERN, MAP)).toEqual([
			"out.js:2:5: \"$x\" in ...var a = 1; foo.$x = a; foo.$x++; foo.$y = 2;...",
		]);
	});

	it("Ignores local variables and strings", () => {
		// Bundlers and transpilers generate variables like `_ref`.
		const code = "var _ref = f(); function g(_ref) { return _ref; }" +
			"console.log(\"_ref\");";
		expect(findSurvivors(code, "out.js", PATTERN, MAP)).toEqual([]);
	});
});
