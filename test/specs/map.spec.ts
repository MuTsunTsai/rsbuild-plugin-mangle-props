import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@rstest/core";

import { createMangleMap } from "../../src/map.ts";

import type { MangleMapOptions } from "../../src/map.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/project");

function create(
	options?: Partial<MangleMapOptions>
): ReturnType<typeof createMangleMap> {
	return createMangleMap({
		root,
		sources: ["src"],
		pattern: /^[$_]/,
		packages: ["lib"],
		reserveFrom: ["e2e"],
		...options,
	});
}

describe("createMangleMap", () => {

	it("Skips names that are not safe to mangle", async () => {
		const { skipped } = await create();
		expect(Object.fromEntries(skipped)).toEqual({
			__dunder: "dunder",
			$e2e: "reserved",
			$exported: "exported",
			_ambiguous: "ambiguous",
			$ambientGlobal: "ambiguous",
			$scriptGlobal: "ambiguous",
			_libProp: "used in dependencies",
			$libString: "used in dependencies",
			_depProp: "used in dependencies",
			$html: "used in HTML",
		});
	});

	it("Gives shorter names to more frequent names", async () => {
		const { map, names } = await create();
		// Local variables in dependencies don't matter.
		expect(Object.keys(map).sort())
			.toEqual([
				"$common", "$common2", "$nsMember", "$otherModule",
				"$runtime", "$typed", "_local", "_rare",
			]);
		// Includes the usage in the script of the Vue SFC,
		// but not in the template.
		expect(names.get("$common")!.count).toBe(4);
		expect(map.$common).toBe("$a");
		// Ties are broken alphabetically.
		expect(map.$common2).toBe("$b");
		expect(map.$nsMember).toBe("$c");
		expect(map.$otherModule).toBe("$d");
		expect(map.$runtime).toBe("$e");
		expect(map._local).toBe("$g");
		expect(map._rare).toBe("$h");
	});

	it("Ignores type-only sites when sorting by frequency", async () => {
		const { map, names } = await create();
		// 3 sites, but only 1 remains after compilation.
		expect(names.get("$typed")!.count).toBe(3);
		expect(names.get("$typed")!.kinds.type).toBe(2);
		// After all the names with 2 runtime sites
		expect(map.$typed).toBe("$f");
	});

	it("Avoids the names that are taken", async () => {
		const { map } = await create({ reserved: ["$a", "$c"] });
		expect(map.$common).toBe("$b");
		expect(map.$common2).toBe("$d");
	});

	it("Lists the members of namespaces to be renamed", async () => {
		const { scoped } = await create();
		// Local variables in other modules cannot be referred to
		// in the namespace, so `$otherModule` is not ambiguous.
		expect(scoped.sort()).toEqual(["$nsMember", "$otherModule"]);
	});

	it("Generates readable names in debug mode", async () => {
		expect((await create({ debug: "" })).map.$common).toBe("_$$common$_");
		expect((await create({ debug: "x" })).map._rare).toBe("_$_rare$x_");
	});

	it("Produces stable digests", async () => {
		const a = await create();
		const b = await create();
		const c = await create({ reserved: ["$common"] });
		expect(a.digest).toBe(b.digest);
		expect(a.digest).not.toBe(c.digest);
	});
});
