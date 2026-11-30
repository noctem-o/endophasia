import { deepStrictEqual, throws } from "node:assert";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const url = pathToFileURL(resolve(process.cwd(), "intervals.mjs"));
const { mergeIntervals } = await import(url.href);

test("D1: sorts starts numerically", () => {
	deepStrictEqual(mergeIntervals([[10, 11], [2, 3], [-0.5, 0]]), [[-0.5, 0], [2, 3], [10, 11]]);
});
test("D2: merges shared endpoints, including points", () => {
	deepStrictEqual(mergeIntervals([[1, 1], [1, 3], [3, 4]]), [[1, 4]]);
});
test("D3: containment never shrinks a merged interval", () => {
	deepStrictEqual(mergeIntervals([[1, 9], [2, 3], [5, 7]]), [[1, 9]]);
});
test("D4: neither orders input nor aliases or mutates a pair", () => {
	const input = Object.freeze([Object.freeze([2, 5]), Object.freeze([1, 3]), Object.freeze([8, 9])]);
	const out = mergeIntervals(input);
	deepStrictEqual(out, [[1, 5], [8, 9]]);
	out[1][0] = 7;
	deepStrictEqual(input, [[2, 5], [1, 3], [8, 9]]);
});
test("D5: refuses reversed endpoints and sparse pairs", () => {
	throws(() => mergeIntervals([[3, 2]]), TypeError);
	throws(() => mergeIntervals([[0, ,]]), TypeError);
});
test("retains valid negative fractional ranges, points and empty results", () => {
	deepStrictEqual(mergeIntervals([[-2.5, -1], [0, 0], [1.5, 2]]), [[-2.5, -1], [0, 0], [1.5, 2]]);
	deepStrictEqual(mergeIntervals([]), []);
});
test("refuses malformed and non-finite endpoints", () => {
	for (const value of [null, [null], [[0]], [[0, "1"]], [[0, Infinity]], [[0, NaN]]])
		throws(() => mergeIntervals(value), TypeError);
});
