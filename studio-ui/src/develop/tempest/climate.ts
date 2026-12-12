import { rainDensityAt, type Wind, windAt } from "../../model/weather.ts";

export function stormTime(seconds: number): number {
	const t = Math.max(0, seconds - 16);
	return seconds - 0.14 * (t - 149 * Math.sin(t / 149)) - 0.06 * (t - 61 * Math.sin(t / 61));
}

export function airflow(wind: Wind, seconds: number) {
	const [a, b] = wind.phases;
	const drift =
		0.01 * seconds +
		0.042 * (Math.sin(0.027 * seconds + a) - Math.sin(a)) +
		0.024 * (Math.sin(0.071 * seconds + b) - Math.sin(b));
	return {
		shift: -Math.sign(wind.bias) * drift,
		slope: wind.bias * 0.3 + 0.7 * windAt(wind, seconds),
		density: rainDensityAt(wind, seconds),
	};
}
