import { deepStrictEqual } from "node:assert";
import { test } from "node:test";
import { mergeIntervals } from "./intervals.mjs";

test("merges ordinary overlap and keeps disjoint intervals", () => {
	deepStrictEqual(mergeIntervals([[1, 3], [2, 4], [7, 8]]), [[1, 4], [7, 8]]);
});

test("empty input has no intervals", () => {
	deepStrictEqual(mergeIntervals([]), []);
});
