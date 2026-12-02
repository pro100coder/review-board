// .github/release-version.sh: the number of the next release, v0.YYMMDD.N, from the existing tags.
// The repo root is mounted at /work in the board service (REVIEW_ROOT defaults to the repo).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

const next = (day, tags) => execFileSync("bash", ["/work/.github/release-version.sh", day], { input: tags.join("\n") }).toString().trim();

test("the first release of a day is .1", () => {
	assert.equal(next("261202", []), "v0.261202.1");
	assert.equal(next("261202", ["v0.261201.4", "v3.0.0"]), "v0.261202.1");
});

test("the next one is one past the day's highest, numerically, even with a deleted tag in between", () => {
	assert.equal(next("261202", ["v0.261202.1", "v0.261202.3"]), "v0.261202.4");
	assert.equal(next("261202", ["v0.261202.9", "v0.261202.10", "v0.261202.2"]), "v0.261202.11");
});

test("tags that only look like the day's are skipped", () => {
	assert.equal(next("261202", ["v0.261202.0-pre.7", "v0.2612021.5", "v0.261202.x"]), "v0.261202.1");
});

test("a malformed day is refused", () => {
	assert.throws(() => next("2612", []), /usage/);
});
