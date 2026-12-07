import type { Site } from "./walk.ts";

/**
 * Finds the names declared in namespaces that cannot be renamed safely,
 * since identifiers in the namespaces with the same names may refer to
 * declarations outside of namespaces.
 *
 * Declarations in different modules never shadow each other,
 * so only those in the same file and the global ones are taken into account.
 */
export class AmbiguityTracker {

	/** Names declared in the bodies of namespaces. */
	public readonly nsDeclared = new Set<string>();

	private readonly _ambiguous = new Set<string>();
	private readonly _global = new Set<string>();
	private _fileNs = new Set<string>();
	private _fileOuter = new Set<string>();

	public add(site: Site): void {
		if(site.inNamespace) {
			this.nsDeclared.add(site.name);
			this._fileNs.add(site.name);
		} else {
			this._fileOuter.add(site.name);
		}
		if(site.global) this._global.add(site.name);
	}

	/**
	 * Ends the current file.
	 * The scripts of a Vue SFC share the same scope,
	 * so this is called after all of them.
	 */
	public endFile(): void {
		for(const name of this._fileNs) {
			if(this._fileOuter.has(name)) this._ambiguous.add(name);
		}
		this._fileNs = new Set();
		this._fileOuter = new Set();
	}

	public getAmbiguous(): Set<string> {
		const result = new Set(this._ambiguous);
		for(const name of this.nsDeclared) {
			if(this._global.has(name)) result.add(name);
		}
		return result;
	}
}
