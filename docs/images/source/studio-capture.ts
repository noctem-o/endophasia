import assert from "node:assert/strict";
import type { Page } from "../../../tests/cockpit-browser.ts";

export const WIDTH = 2560;
export const HEIGHT = 1440;

/** Use the built Develop atmosphere and its existing seeded test clock. */
export async function selectTempest(page: Page) {
	await page.waitFor("document.querySelector('[data-testid=atmosphere]')");
	await page.eval(`(() => {
		document.documentElement.dataset.weather = 'seed:13,clock:manual';
		const select = document.querySelector('[data-testid=atmosphere]');
		Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'tempest');
		select.dispatchEvent(new Event('change', { bubbles: true }));
	})()`);
	await page.waitFor("document.querySelector('.tempest-sky')?.dataset.state === 'manual'");
	await page.eval(`(() => {
		const sky = document.querySelector('.tempest-sky');
		for (const seconds of [3, 2.05, 0.064]) sky.dispatchEvent(new CustomEvent('weather-step', { detail: seconds }));
	})()`);
	const weather = await page.eval<{ atmosphere: string; level: number }>(`({
		atmosphere: document.querySelector('#develop-workspace').dataset.atmosphere,
		level: Number(document.querySelector('.tempest-sky').dataset.level),
	})`);
	assert.equal(weather.atmosphere, "tempest");
	assert.ok(weather.level > 0.7 && weather.level <= 1, "Expected the seeded local stroke");
}

/** Validate full-window output and guard against publishing access tokens or host paths. */
export async function captureStudio(page: Page, credentials: readonly string[] = []) {
	const facts = await page.eval<{
		width: number;
		height: number;
		dpr: number;
		mark: boolean;
		safe: boolean;
		origin: string;
	}>(`(async () => {
		await document.fonts.ready;
		await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const mark = document.querySelector('.topbar .sigil');
		const text = document.body.innerText;
		const codes = ${JSON.stringify(credentials)};
		return {
			width: innerWidth,
			height: innerHeight,
			dpr: devicePixelRatio,
			mark: mark?.querySelector('rect')?.getAttribute('width') === '504' && mark.querySelectorAll('circle').length === 6,
			safe: !text.includes(location.pathname) && !/\\/(?:home|Users)\\//.test(text) &&
				codes.every(code => !text.includes(code) && ![...document.querySelectorAll('input')].some(input => input.value === code)),
			origin: location.origin,
		};
	})()`);
	assert.equal(facts.width, WIDTH);
	assert.equal(facts.height, HEIGHT);
	assert.equal(facts.dpr, 1);
	assert.ok(facts.mark, "Expected the shipped Studio mark");
	assert.ok(facts.safe, "Unexpected visible capability, credentials, or home path");
	assert.equal(new URL(facts.origin).hostname, "127.0.0.1");
	assert.ok(page.seen.requests.every(url => new URL(url).origin === facts.origin), "Unexpected request origin");
	const pixels = await page.screenshot();
	assert.equal(pixels.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
	assert.equal(pixels.readUInt32BE(16), WIDTH);
	assert.equal(pixels.readUInt32BE(20), HEIGHT);
	return pixels;
}
