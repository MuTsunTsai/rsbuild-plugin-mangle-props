import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@rstest/core";

import { createMangleMap } from "../../src/map.ts";

const root = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)), "../fixtures/typed"
);

function create(tsconfig?: string[]): ReturnType<typeof createMangleMap> {
	return createMangleMap({
		root,
		sources: ["src"],
		pattern: /^[$_]/,
		packages: ["tlib"],
		tsconfig,
	});
}

describe("Type-aware dependency check", () => {

	it("Reserves all names used in dependencies without types", async () => {
		const { map } = await create();
		expect(Object.keys(map)).toEqual([]);
	});

	it("Mangles the names only used by our own objects", async () => {
		const { map, skipped, typedSafe } = await create(["tsconfig.json"]);
		expect(Object.keys(map).sort()).toEqual(["_destructured", "_shared"]);
		// These are excluded from the verification after the build.
		expect(typedSafe.sort()).toEqual(["_destructured", "_shared"]);
		expect(Object.fromEntries(skipped)).toEqual({
			// Accessing a member of the dependency
			_touched: "used in dependencies",
			// Overriding a member of the dependency
			_override: "used in dependencies",
			// Contextually typed by a type of the dependency
			_ctx: "used in dependencies",
			// Our object passed as a type of the dependency
			_flow: "used in dependencies",
			// Unknown type
			_any: "used in dependencies",
			// Used in a file that is not type-checked
			_vue: "used in dependencies",
		});
	});
});
