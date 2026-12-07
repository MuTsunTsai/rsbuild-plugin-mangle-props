import type { Point } from "tlib";

// Declaration files in the sources are checked as well;
// `_declared` is our own.
export interface Mine2 {
	_declared: number;
}

// Overriding a member of an interface of the dependency; not safe.
export interface Extended extends Point {
	_viaDts: number;
}
