export function mergeIntervals(intervals) {
	if (!Array.isArray(intervals)) throw new TypeError("Expected intervals");
	for (const pair of intervals) {
		if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite))
			throw new TypeError("Expected a finite numeric pair");
	}
	intervals.sort();
	const merged = [];
	for (const interval of intervals) {
		const last = merged.at(-1);
		if (last && interval[0] < last[1]) last[1] = interval[1];
		else merged.push(interval);
	}
	return merged;
}
