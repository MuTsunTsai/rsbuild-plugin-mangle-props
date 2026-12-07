import { Base, Thing, configure, take, use } from "tlib";

// Our own properties; safe although the names are used in tlib.
export class Mine {
	public _shared = 1;
	public _flow = 2;
	public _destructured = 3;
}

const mine = new Mine();
mine._shared++;
const { _destructured } = mine;

export class Mine2 {
	public _libOwn = 1;
	public _partial = 2;
}
// Passing an object of tlib to tlib doesn't involve our `_libOwn`.
use(new Thing());
// `Partial` is declared in the TypeScript library, but `_partial` is ours.
function update(m: Partial<Mine2>): void { console.log(m); }
update(new Mine2());

// Bound to the members of tlib; not safe.
export class Sub extends Base {
	public override _override(): void { /* empty */ }
}
take(mine); // `_flow` of Mine is read by tlib
configure({ _ctx: 1 });
new Thing()._touched++;

// Unknown
declare const a: any;
a._any;

console.log(_destructured);
