import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMangleMap, findPackage } from "./map.ts";
import { findSurvivors } from "./verify.ts";

import type { RsbuildPlugin, RsbuildPluginAPI } from "@rsbuild/core";
import type { MangleMap } from "./map.ts";
import type { LoaderOptions } from "./loader.ts";

export type { MangleMap, NameInfo, SkipReason } from "./map.ts";

const dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PluginManglePropsOptions {

	/**
	 * Directories containing the source code to be mangled,
	 * relative to the project root.
	 * @default ["src"]
	 */
	sources?: string[];

	/**
	 * Property names to be mangled.
	 * @default /^[$_]/
	 */
	pattern?: RegExp;

	/**
	 * Additional names that should not be mangled.
	 */
	reserved?: string[];

	/**
	 * Directories (relative to the project root) containing code that
	 * accesses the output from outside, such as end-to-end tests using
	 * `page.evaluate()`. Property names matching {@link pattern} in them
	 * will not be mangled.
	 */
	reserveFrom?: string[];

	/**
	 * Packages to be scanned (together with their dependencies, recursively).
	 * Any property name or string matching {@link pattern} in them
	 * will not be mangled. `@swc/helpers` is always included.
	 * @default the `dependencies` in package.json
	 */
	packages?: string[];

	/**
	 * tsconfig files (relative to the root) of the sources.
	 * If given, the type checker is used to decide whether the properties
	 * with names used in `packages` belong to the packages; if none of them
	 * do, the names are mangled anyway. Project references are followed.
	 */
	tsconfig?: string | string[];

	/**
	 * Generates readable names for diagnosing problems caused by mangling,
	 * in the same format as the `debug` option of Terser's property mangling:
	 * `$foo` becomes `_$$foo$_`, or `_$$foo$<debug>_` if a string is given.
	 *
	 * The names still differ from the original ones, so a problem caused by
	 * mangling (e.g. accessing a property by a computed name) can still be
	 * reproduced. Changing the string between builds helps finding code that
	 * depends on specific names.
	 * @default false
	 */
	debug?: boolean | string;

	/**
	 * Whether to check that no mangled name survives in the output JavaScript.
	 * @default true
	 */
	verify?: boolean;

	/**
	 * Writes a report of the mangling to the given path (relative to the
	 * project root), including the map and the names that are not mangled
	 * (with the reasons).
	 */
	report?: string;

	/**
	 * Only enable the plugin in production mode.
	 * @default true
	 */
	productionOnly?: boolean;
}

interface Context {
	api: RsbuildPluginAPI;
	options: PluginManglePropsOptions;
	sources: string[];
	pattern: RegExp;
	enabled: () => boolean;
	getResult: () => Promise<MangleMap>;
}

/**
 * Mangles property names consistently across all modules.
 *
 * Minifiers (SWC, Terser) can only mangle properties per output file,
 * which breaks as soon as a property is used across chunks or workers.
 * Instead, this plugin scans all sources once to build a global map,
 * and renames properties in each module by a loader before transpiling.
 */
export function pluginMangleProps(
	options: PluginManglePropsOptions = {}
): RsbuildPlugin {
	return {
		name: "plugin-mangle-props",
		setup(api) {
			const ctx = createContext(api, options);
			setupCache(ctx);
			setupLoader(ctx);
			if(options.verify !== false) setupVerification(ctx);
		},
	};
}

function createContext(
	api: RsbuildPluginAPI, options: PluginManglePropsOptions
): Context {
	const sources = options.sources ?? ["src"];
	// Remove the flags that make `test()` stateful.
	const p = options.pattern ?? /^[$_]/;
	const pattern = new RegExp(p.source, p.flags.replace(/[gy]/g, ""));
	const productionOnly = options.productionOnly ?? true;
	const enabled = (): boolean =>
		!productionOnly || process.env.NODE_ENV === "production";

	let promise: Promise<MangleMap> | undefined;
	const build = async (): Promise<MangleMap> => {
		const root = api.context.rootPath;
		const result = await createMangleMap({
			root,
			sources,
			pattern,
			reserved: options.reserved,
			reserveFrom: options.reserveFrom,
			packages: getPackages(root, options.packages),
			cacheDir: path.join(api.context.cachePath, "mangle-props"),
			tsconfig: typeof options.tsconfig == "string" ?
				[options.tsconfig] : options.tsconfig,
			debug: options.debug === true ? "" : options.debug || undefined,
		});
		if(options.report) {
			writeReport(path.resolve(root, options.report), result);
		}
		return result;
	};
	const getResult = (): Promise<MangleMap> => promise ??= build();

	return { api, options, sources, pattern, enabled, getResult };
}

/**
 * Invalidates the persistent cache when the map changes.
 */
function setupCache({ api, enabled, getResult }: Context): void {
	api.modifyRsbuildConfig(async config => {
		if(!enabled()) return;
		const cache = config.performance?.buildCache;
		if(!cache) return;
		const { digest } = await getResult();
		const obj = typeof cache == "object" ? cache : {};
		config.performance!.buildCache = {
			...obj,
			cacheDigest: [...obj.cacheDigest ?? [], digest],
		};
	});
}

function setupLoader(ctx: Context): void {
	const { api, enabled, getResult, pattern } = ctx;
	api.modifyBundlerChain(async (chain, { CHAIN_ID }) => {
		if(!enabled()) return;
		const { map, scoped } = await getResult();
		const loaderOptions: LoaderOptions = {
			map,
			scoped,
			pattern: pattern.source,
			flags: pattern.flags,
			include: ctx.sources.map(
				s => path.resolve(api.context.rootPath, s)
			),
		};
		chain.module.rule(CHAIN_ID.RULE.JS)
			.oneOf(CHAIN_ID.ONE_OF.JS_MAIN)
			.use("mangle-props")
			// Loaders run from right to left, so this runs before SWC.
			.after(CHAIN_ID.USE.SWC)
			.loader(path.join(dirname, "loader.js"))
			.options(loaderOptions);
	});
}

/**
 * Makes sure that no original name survives in the output.
 */
function setupVerification(ctx: Context): void {
	const { api, enabled, getResult, pattern } = ctx;
	api.processAssets({ stage: "summarize" }, async ({ assets, compilation }) => {
		if(!enabled()) return;
		const result = await getResult();
		// Names mangled thanks to the types are still used by the
		// dependencies, so they cannot be checked in the output.
		const map = Object.fromEntries(Object.entries(result.map)
			.filter(([name]) => !result.typedSafe.includes(name)));
		const errors: string[] = [];
		for(const [name, asset] of Object.entries(assets)) {
			if(!/\.(c|m)?js$/.test(name)) continue;
			const code = asset.source().toString();
			errors.push(...findSurvivors(code, name, pattern, map));
		}
		if(errors.length) {
			const { WebpackError } = compilation.compiler.rspack;
			compilation.errors.push(new WebpackError(
				"[plugin-mangle-props] Original property names found in the " +
				"output (the sources may access them in unsupported ways):\n" +
				errors.join("\n")
			));
		}
	});
}

function getPackages(root: string, packages?: string[]): string[] {
	if(!packages) {
		const pkgFile = path.join(root, "package.json");
		const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
		packages = Object.keys(pkg.dependencies ?? {});
	}
	// Helpers injected by SWC.
	const helpers = findPackage(root, "@swc/helpers") ??
		findPackage(findPackage(root, "@rsbuild/core"), "@swc/helpers");
	return helpers ? [...packages, helpers] : packages;
}

function writeReport(file: string, result: MangleMap): void {
	const count = (name: string): number => result.names.get(name)!.count;
	const typed = new Set(result.typedSafe);
	const mangled = Object.entries(result.map).map(([name, to]) => [name, {
		mangled: to,
		count: count(name),
		// Used in dependencies, but the types show they are different.
		...typed.has(name) ? { typed: true } : {},
	}]);
	const skipped = [...result.skipped]
		.map(([name, reason]) => [name, { reason, count: count(name) }]);
	const report = {
		mangled: Object.fromEntries(mangled),
		skipped: Object.fromEntries(skipped),
	};
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(report, null, "\t"));
}
