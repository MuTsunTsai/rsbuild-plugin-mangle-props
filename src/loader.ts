import path from "node:path";
import remapping from "@jridgewell/remapping";

import { mangleCode } from "./transform.ts";

import type { LoaderContext } from "@rspack/core";
import type { SourceMapInput } from "@jridgewell/remapping";

export interface LoaderOptions {
	map: Record<string, string>;
	/** Source of the pattern. */
	pattern: string;
	/** Flags of the pattern. */
	flags: string;
	/** Absolute paths of the source directories. */
	include: string[];
	/** Names declared in namespaces. */
	scoped: string[];
}

type InputMap = string | SourceMapInput | undefined;
type CallbackParams = Parameters<LoaderContext["callback"]>;
type OutputMap = CallbackParams[2];
// eslint-disable-next-line @typescript-eslint/no-magic-numbers
type Meta = CallbackParams[3];

/**
 * Property mangling loader. It must run before TypeScript is transpiled,
 * so that class fields, parameter properties etc. are renamed in the source.
 */
export default function loader(
	this: LoaderContext<LoaderOptions>,
	content: string, inputMap?: InputMap, meta?: Meta
): void {
	const { map, pattern, flags, include, scoped } = this.getOptions();
	const file = path.resolve(this.resourcePath);
	const output = (code: string, outputMap: unknown): void =>
		this.callback(null, code, outputMap as OutputMap, meta);

	if(!include.some(dir => file.startsWith(dir + path.sep))) {
		output(content, inputMap);
		return;
	}

	const result = mangleCode(content, file, {
		pattern: new RegExp(pattern, flags),
		map,
		scoped: new Set(scoped),
		sourceMap: this.sourceMap,
	});
	if(!result.map) {
		// Either nothing is changed, or source maps are not needed.
		output(result.code, result.code === content ? inputMap : undefined);
	} else if(inputMap) {
		// Chain with the map from the previous loader
		// (e.g. the script block of a Vue SFC).
		const input = typeof inputMap == "string" ?
			JSON.parse(inputMap) as SourceMapInput : inputMap;
		const ours = result.map as SourceMapInput;
		output(result.code, remapping([ours, input], () => null));
	} else {
		output(result.code, result.map);
	}
}
