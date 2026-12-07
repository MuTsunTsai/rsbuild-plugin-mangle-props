import MagicString from "magic-string";

import { findSites } from "./walk.ts";

import type { SourceMap } from "magic-string";
import type { SiteKind } from "./walk.ts";

const RENAMED = new Set<SiteKind>([
	"access", "decl", "type", "binding", "string", "param",
]);

export interface MangleResult {
	code: string;
	/** `undefined` if nothing is changed, or if `sourceMap` is false. */
	map?: SourceMap;
}

export interface MangleOptions {
	pattern: RegExp;
	/** Original name to mangled name. */
	map: Record<string, string>;
	/**
	 * Names declared in namespaces. Identifiers with these names in
	 * namespaces are renamed together with the properties.
	 */
	scoped?: ReadonlySet<string>;
	/** Whether to generate a source map. */
	sourceMap?: boolean;
}

/**
 * Renames the properties in the given source according to the map.
 */
export function mangleCode(
	code: string, fileName: string, options: MangleOptions
): MangleResult {
	const { pattern, map, scoped = new Set(), sourceMap = false } = options;
	const sites = findSites(code, fileName, pattern)
		.filter(s => Object.hasOwn(map, s.name));
	if(sites.length == 0) return { code };

	const s = new MagicString(code);
	for(const site of sites) {
		const mangled = map[site.name];
		// Whether the identifier refers to a variable declared in a namespace.
		const isScoped = site.inNamespace && scoped.has(site.name);
		if(site.kind == "shorthand" && !isScoped) {
			// `{ $x }` => `{ $a: $x }`
			s.appendLeft(site.start, `${mangled}: `);
		} else if(
			RENAMED.has(site.kind) ||
			// For shorthands, both the property and the variable are renamed.
			isScoped && (site.kind == "scoped" || site.kind == "shorthand")
		) {
			// Keep the original names in the source map.
			s.overwrite(site.start, site.end, mangled, { storeName: true });
		}
	}
	return {
		code: s.toString(),
		map: sourceMap ? s.generateMap({
			source: fileName,
			includeContent: true,
			hires: "boundary",
		}) : undefined,
	};
}
