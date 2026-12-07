// `$typed` appears often, but mostly in types that are erased.
interface Typed {
	$typed: number;
}

export function d(a: Typed, b: { $typed: number }): object {
	const o = { $runtime: 1 };
	o.$runtime++;
	return [a, b, o, { $typed: 1 }];
}
