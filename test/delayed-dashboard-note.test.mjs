import assert from"node:assert/strict";
import{readFileSync}from"node:fs";
import test from"node:test";
test("dashboard page renders the shared delayed note",()=>{
const page=readFileSync("src/app/(platform)/dashboard/page.tsx","utf8");
assert.match(page,/DelayedNote/);
assert.match(page,/import \{ DelayedNote \} from "@\/components\/market\/delayed-note"/);
assert.doesNotMatch(page,/Prices may be delayed\./);
});
