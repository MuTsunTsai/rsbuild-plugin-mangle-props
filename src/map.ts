import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { AmbiguityTracker } from "./ambiguity.ts";
import { findTypedSafe } from "./typed.ts";
import { findExports, findSites } from "./walk.ts";

import type { SiteKind } from "./walk.ts";
import type * as VueCompilerSFC from "@vue/compiler-sfc";

export interface MangleMapOptions {
	/** The project root. */
	root: string;
	/** Source directories (relative to root) to be mangled. */
	sources: string[];
	/** Property names to be mangled. */
	pattern: RegExp;
	/** Additional names that should not be mangled. */
	reserved?: string[];
	/** Directories (relative to root) whose property names are reserved. */
	reserveFrom?: string[];
	/**
	 * Packages whose code is scanned for names to be reserved
	 * (with their dependencies). Each entry is either a package name
	 * or an absolute path to a package directory.
	 */
	packages: string[];
	/** Directory for caching the scanning results of packages. */
	cacheDir?: string;
	/**
	 * tsconfig files (relative to root) for deciding with types whether
	 * the names used in the packages can still be mangled.
	 */
	tsconfig?: string[];
	/**
	 * If set, generates readable names `_$<name>$<debug>_` instead of short
	 * names; see the `debug` option of the plugin.
	 */
	debug?: string;
}

export interface NameInfo {
	/** Total number of sites. */
	count: number;
	kinds: Partial<Record<SiteKind, number>>;
	files: Set<string>;
}

export type SkipReason =
	"dunder" | "reserved" | "exported" | "ambiguous" |
	"used in dependencies" | "used in HTML";

export interface MangleMap {
	/** Original name to mangled name. */
	map: Record<string, string>;
	/** Names declared in namespaces (and mangled). */
	scoped: string[];
	/**
	 * Names used in the dependencies but mangled anyway, since the types
	 * show that the properties in the sources are not theirs.
	 */
	typedSafe: string[];
	/** Hash of the map. */
	digest: string;
	/** Names matching the pattern that are not mangled, with the reasons. */
	skipped: Map<string, SkipReason>;
	names: Map<string, NameInfo>;
}

const SOURCE_EXT = /\.(ts|tsx|mts|cts|vue)$/;
const SCRIPT_EXT = /\.(ts|tsx|mts|cts|vue|js|jsx|mjs|cjs)$/;
const HTML_EXT = /\.html?$/;
const DIGEST_LENGTH = 16;

type VueSFC = typeof VueCompilerSFC;

interface SourceScan {
	names: Map<string, NameInfo>;
	exported: Set<string>;
	htmlTokens: Set<string>;
	/** Names declared in the bodies of namespaces. */
	nsDeclared: Set<string>;
	/**
	 * Names declared in namespaces that identifiers in the namespaces may
	 * not refer to, since they are also declared outside of namespaces,
	 * in the same file or globally.
	 */
	ambiguous: Set<string>;
}

interface Exclusions extends SourceScan {
	reserved: Set<string>;
	libTokens: Set<string>;
	/** Names in `libTokens` that can be mangled according to the types. */
	typedSafe: Set<string>;
}

/**
 * Scans all sources and decides how each property name is mangled.
 */
export async function createMangleMap(
	options: MangleMapOptions
): Promise<MangleMap> {
	const { root, pattern } = options;
	const sfc = await loadVueIfNeeded(root, [
		...options.sources, ...options.reserveFrom ?? [],
	]);
	const scan = scanSources(options, sfc);
	const libTokens = scanPackages(
		root, options.packages, pattern, options.cacheDir
	);
	const ex: Exclusions = {
		...scan,
		reserved: scanReserved(options, sfc),
		libTokens,
		typedSafe: findTypedSafe(options, scan.names, libTokens),
	};

	const skipped = new Map<string, SkipReason>();
	const candidates: string[] = [];
	for(const name of scan.names.keys()) {
		const reason = getSkipReason(name, ex);
		if(reason) skipped.set(name, reason);
		else candidates.push(name);
	}

	const map = assignNames(candidates, ex, options.debug);
	const scoped = [...scan.nsDeclared].filter(n => Object.hasOwn(map, n));
	const digest = createHash("sha256")
		.update(JSON.stringify([map, scoped]))
		.digest("hex")
		.slice(0, DIGEST_LENGTH);
	const typedSafe = [...ex.typedSafe].filter(n => Object.hasOwn(map, n));
	return { map, scoped, typedSafe, digest, skipped, names: scan.names };
}

function getSkipReason(name: string, ex: Exclusions): SkipReason | null {
	if(name.startsWith("__")) return "dunder";
	if(ex.reserved.has(name)) return "reserved";
	if(ex.exported.has(name)) return "exported";
	// Identifiers in namespaces with this name may refer to outer variables.
	if(ex.ambiguous.has(name)) return "ambiguous";
	if(ex.libTokens.has(name) && !ex.typedSafe.has(name)) {
		return "used in dependencies";
	}
	if(ex.htmlTokens.has(name)) return "used in HTML";
	return null;
}

function scanSources(options: MangleMapOptions, sfc?: VueSFC): SourceScan {
	const { root, pattern } = options;
	const names = new Map<string, NameInfo>();
	const exported = new Set<string>();
	const htmlTokens = new Set<string>();
	const tracker = new AmbiguityTracker();

	function addSites(code: string, file: string, rel: string): void {
		for(const e of findExports(code, file)) exported.add(e);
		for(const site of findSites(code, file, pattern)) {
			if(site.declaration) tracker.add(site);
			if(site.kind == "outer") continue;
			let info = names.get(site.name);
			if(!info) {
				info = { count: 0, kinds: {}, files: new Set() };
				names.set(site.name, info);
			}
			info.count++;
			info.kinds[site.kind] = (info.kinds[site.kind] ?? 0) + 1;
			info.files.add(rel);
		}
	}

	for(const dir of options.sources) {
		const full = path.join(root, dir);
		// Inline scripts in HTML may refer to properties by names.
		for(const file of listFiles(full, HTML_EXT)) {
			addTokens(fs.readFileSync(file, "utf8"), pattern, htmlTokens);
		}
		for(const file of listFiles(full, SOURCE_EXT)) {
			const rel = path.relative(root, file).replace(/\\/g, "/");
			for(const code of getScripts(file, sfc)) addSites(code, file, rel);
			tracker.endFile();
		}
	}
	return {
		names, exported, htmlTokens,
		nsDeclared: tracker.nsDeclared,
		ambiguous: tracker.getAmbiguous(),
	};
}

function scanReserved(options: MangleMapOptions, sfc?: VueSFC): Set<string> {
	const reserved = new Set(options.reserved);
	const files = (options.reserveFrom ?? []).flatMap(dir => [
		...listFiles(path.join(options.root, dir), SCRIPT_EXT),
	]);
	for(const file of files) {
		for(const code of getScripts(file, sfc)) {
			for(const site of findSites(code, file, options.pattern)) {
				// Local variables don't matter.
				if(site.kind != "outer") reserved.add(site.name);
			}
		}
	}
	return reserved;
}

function assignNames(
	candidates: string[], ex: Exclusions, debug?: string
): Record<string, string> {
	const { names } = ex;
	// Names that cannot be generated:
	// anything that appears in the sources or dependencies.
	const taken = new Set([
		...ex.libTokens, ...ex.htmlTokens, ...names.keys(),
		...ex.exported, ...ex.reserved,
	]);

	// More frequent names get shorter names. Type-only sites are erased
	// by the compiler, so they don't count.
	const weight = (name: string): number => {
		const info = names.get(name)!;
		return info.count - (info.kinds.type ?? 0);
	};
	candidates.sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
	const map: Record<string, string> = {};
	const gen = nameGenerator(taken);
	for(const name of candidates) {
		map[name] = debug === undefined ? gen() : debugName(name, debug, taken);
	}
	return map;
}

/**
 * Since the names always start with `$`, digits etc. can be used
 * from the second character on.
 */
const CHARS =
	"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$";

/**
 * Generates `$a`, `$b`, ..., `$Z`, `$0`, ..., `$9`, `$_`, `$$`, `$aa`, ...
 * The leading `$` ensures that mangled names never collide with
 * ordinary property names.
 */
function nameGenerator(taken: Set<string>): () => string {
	let i = 0;
	return () => {
		for(;;) {
			const name = "$" + encode(i++);
			if(!taken.has(name)) return name;
		}
	};
}

/**
 * Same format as the `debug` option of Terser's property mangling.
 */
function debugName(name: string, suffix: string, taken: Set<string>): string {
	let result = `_$${name}$${suffix}_`;
	while(taken.has(result)) result += "_";
	return result;
}

/** Bijective base-64, so that no length is skipped. */
function encode(n: number): string {
	let result = CHARS[n % CHARS.length];
	n = Math.floor(n / CHARS.length);
	while(n > 0) {
		n--;
		result += CHARS[n % CHARS.length];
		n = Math.floor(n / CHARS.length);
	}
	return result;
}

function addTokens(
	content: string, pattern: RegExp, tokens: Set<string>
): void {
	for(const [token] of content.matchAll(/[\w$]+/g)) {
		if(pattern.test(token)) tokens.add(token);
	}
}

/**
 * Loads the Vue SFC compiler if there's any `.vue` file.
 */
async function loadVueIfNeeded(
	root: string, dirs: string[]
): Promise<VueSFC | undefined> {
	const hasVue = dirs.some(
		dir => !listFiles(path.join(root, dir), /\.vue$/).next().done
	);
	return hasVue ? await import("@vue/compiler-sfc") : undefined;
}

/**
 * Returns the script contents of a source file.
 */
function getScripts(file: string, sfc?: VueSFC): string[] {
	const content = fs.readFileSync(file, "utf8");
	if(!file.endsWith(".vue")) return [content];
	if(!sfc) throw new Error("Vue SFC compiler is not loaded.");
	const { descriptor } = sfc.parse(content, { filename: file });
	return [descriptor.script, descriptor.scriptSetup]
		.filter(s => s !== null)
		.map(s => s.content);
}

function* listFiles(dir: string, test: RegExp): Generator<string> {
	if(!fs.existsSync(dir)) return;
	for(const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if(entry.isDirectory()) {
			if(entry.name != "node_modules") yield* listFiles(full, test);
		} else if(test.test(entry.name)) {
			yield full;
		}
	}
}

const LIB_EXT = /\.(c|m)?js$/;
const CACHE_VERSION = 1;

type PackageCache = Record<string, string[]>;

/**
 * Collects the property names and strings matching the pattern
 * in the given packages and their dependencies (recursively).
 */
function scanPackages(
	root: string, packages: string[], pattern: RegExp, cacheDir?: string
): Set<string> {
	const tokens = new Set<string>();
	const visited = new Set<string>();
	const cacheFile = cacheDir && path.join(cacheDir, "packages.json");
	const cache = readCache(cacheFile);
	const newCache: PackageCache = {};

	function scanPackage(dir: string): void {
		dir = fs.realpathSync(dir);
		if(visited.has(dir)) return;
		visited.add(dir);
		const pkgFile = path.join(dir, "package.json");
		const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
		// Package directories of pnpm contain the version,
		// but we add the version anyway for other package managers.
		const key = `${CACHE_VERSION}|${pattern}|${dir}@${pkg.version}`;
		const result = cache[key] ?? scanPackageFiles(dir, pattern);
		newCache[key] = result;
		for(const token of result) tokens.add(token);
		const deps = { ...pkg.dependencies, ...pkg.peerDependencies };
		for(const dep of Object.keys(deps)) {
			const depDir = findPackage(dir, dep);
			if(depDir) scanPackage(depDir);
		}
	}

	for(const name of packages) {
		const dir = path.isAbsolute(name) ? name : findPackage(root, name);
		if(dir) scanPackage(dir);
	}

	if(cacheFile) {
		fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
		fs.writeFileSync(cacheFile, JSON.stringify(newCache));
	}
	return tokens;
}

function readCache(cacheFile: string | undefined): PackageCache {
	if(!cacheFile || !fs.existsSync(cacheFile)) return {};
	try {
		return JSON.parse(fs.readFileSync(cacheFile, "utf8"));
	} catch {
		return {};
	}
}

function scanPackageFiles(dir: string, pattern: RegExp): string[] {
	// Skip parsing files without any candidate
	// (any identifier or string matching the pattern).
	const source = pattern.source.replace(/^\^/, "(?<![\\w$])");
	const quickTest = new RegExp(source, pattern.flags);
	const set = new Set<string>();
	for(const file of listFiles(dir, LIB_EXT)) {
		const content = fs.readFileSync(file, "utf8");
		if(!quickTest.test(content)) continue;
		for(const site of findSites(content, file, pattern, true)) {
			// Local variables in dependencies don't matter.
			if(site.kind != "scoped" && site.kind != "outer") set.add(site.name);
		}
	}
	return [...set];
}

/**
 * Finds a package the same way as Node.js does.
 * With pnpm, this also finds the dependencies of a package
 * in `.pnpm/<package>@<version>/node_modules`.
 */
export function findPackage(
	from: string | undefined, name: string
): string | undefined {
	if(!from) return undefined;
	let dir = fs.realpathSync(from);
	for(;;) {
		const candidate = path.join(dir, "node_modules", name);
		if(fs.existsSync(path.join(candidate, "package.json"))) return candidate;
		const parent = path.dirname(dir);
		if(parent == dir) return undefined;
		dir = parent;
	}
}
