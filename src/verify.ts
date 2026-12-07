import { findSites } from "./walk.ts";

const CONTEXT_LENGTH = 40;

/**
 * Lists the original names used as property names in the output,
 * with the first location of each name.
 */
export function findSurvivors(
	code: string, fileName: string, pattern: RegExp,
	map: Record<string, string>
): string[] {
	const found = new Map<string, number>();
	for(const site of findSites(code, fileName, pattern)) {
		// Local variables in the output don't matter.
		if(site.kind == "scoped" || site.kind == "outer") continue;
		if(!Object.hasOwn(map, site.name) || found.has(site.name)) continue;
		found.set(site.name, site.start);
	}
	return [...found].map(([name, index]) => {
		const lines = code.slice(0, index).split("\n");
		const line = lines.length;
		const column = lines[line - 1].length + 1;
		const context = code
			.slice(Math.max(0, index - CONTEXT_LENGTH), index + CONTEXT_LENGTH)
			.replace(/\s+/g, " ");
		return `${fileName}:${line}:${column}: "${name}" in ...${context}...`;
	});
}
