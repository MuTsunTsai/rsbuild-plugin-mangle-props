// Local declarations in a module are not visible in other files.
export function c(): object {
	const $otherModule = 1;
	return { $otherModule };
}
