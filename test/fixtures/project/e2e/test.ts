declare const a: { $e2e: number };
a.$e2e = 1;

// Local variables don't make the names reserved.
export function f(_rare: number): number {
	const _local = _rare;
	return _local;
}
