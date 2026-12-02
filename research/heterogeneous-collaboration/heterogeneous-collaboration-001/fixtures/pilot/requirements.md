# Merge time intervals

Implement `mergeIntervals(intervals)` for an array of two-element arrays of finite numbers `[start, end]` with `start <= end`. Endpoints may be negative or fractional. Throw `TypeError` for invalid input.

Return new arrays sorted numerically by start, merging overlaps and adjacent intervals that share an endpoint. Contained intervals must never shrink a result. Zero-length intervals and the empty input are valid. Never mutate or alias any caller arrays. Keep the function dependency-free and keep its existing export.
