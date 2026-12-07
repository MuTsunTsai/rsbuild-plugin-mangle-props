export class A {
	public $common = 1;
	public $common2 = 2;
	public _rare = 3;
	public _libProp = 4;
	public $libString = 5;
	public _depProp = 6;
	public _local = 7;
	public __dunder = 8;
	public $e2e = 9;
	public $html = 10;

	public f(): number {
		return this.$common + this.$common + this.$common2;
	}
}

export function $exported(): void { /* empty */ }

const _ambiguous = 0;

export namespace NS {
	export const $nsMember = 1;
	// May refer to the outer variable.
	export const _ambiguous = 1;
	// Declared outside of namespaces only in another module (c.ts).
	export const $otherModule = 1;
	// Declared globally (global.d.ts and script.ts).
	export const $ambientGlobal = 1;
	export const $scriptGlobal = 1;
}

NS._ambiguous;
