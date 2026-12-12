import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { loadEndoStudioUiFilesV0 } from "../../cockpit-http/studio-ui.ts";
import { Browser, findBrowser } from "../../tests/cockpit-browser.ts";
import { removeTempRoots } from "../../tests/cockpit-fixtures.ts";
import { serve, stopServers } from "../../tests/cockpit-http-fixtures.ts";
import { developStore } from "../../tests/studio-develop-fixtures.ts";

function instrument() {
	const cpu = [];
	const gpu = [];
	const cadence = [];
	const pending = [];
	let gl;
	let timer;
	let query;
	let draw = false;
	let measuring = false;
	let last = 0;
	let disjoint = 0;
	const webgl = WebGL2RenderingContext.prototype;
	const flat = CanvasRenderingContext2D.prototype;
	const use = webgl.useProgram;
	const clear = flat.clearRect;
	webgl.useProgram = function (program) {
		if (!gl) {
			gl = this;
			timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
		}
		if (measuring && !draw && timer && pending.length < 16) {
			query = gl.createQuery();
			gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
		}
		draw = true;
		return use.call(this, program);
	};
	flat.clearRect = function (...args) {
		if (this.canvas.classList.contains("weather-rain")) draw = true;
		return clear.apply(this, args);
	};
	const frame = window.requestAnimationFrame.bind(window);
	window.requestAnimationFrame = (fn) =>
		frame((now) => {
			draw = false;
			measuring = true;
			const start = performance.now();
			fn(now);
			const elapsed = performance.now() - start;
			measuring = false;
			if (!draw) return;
			if (query) {
				gl.endQuery(timer.TIME_ELAPSED_EXT);
				pending.push(query);
				query = null;
			}
			if (timer) {
				if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
					disjoint++;
					for (const stale of pending.splice(0)) gl.deleteQuery(stale);
				}
				while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
					const ready = pending.shift();
					gpu.push(gl.getQueryParameter(ready, gl.QUERY_RESULT) / 1e6);
					gl.deleteQuery(ready);
				}
			}
			cpu.push(elapsed);
			if (last) cadence.push(now - last);
			last = now;
		});
	window.sample = () => ({ cpu, gpu, cadence, disjoint });
}

function report(series) {
	const values = series.slice(30).sort((a, b) => a - b);
	if (!values.length) return null;
	return {
		n: values.length,
		ms: [0.5, 0.95, 0.99].map((q) => Number(values[Math.floor(q * values.length)].toFixed(3))),
	};
}

const executable = findBrowser();
if (!executable) throw new Error("Set CHROME_BIN to an accelerated Chromium launcher");
const browser = await Browser.launch(executable);
try {
	const server = await serve(developStore(), { ui: loadEndoStudioUiFilesV0(resolve("dist/studio-ui")) });
	for (const mode of ["storm", "tempest"]) {
		const page = await browser.open(2560, 1440);
		await page.resize(2560, 1440, 1.5);
		await page.goto(`${server.baseUrl}/`);
		await page.settled();
		await page.click("button[data-workspace=develop]");
		await page.waitFor("document.querySelector('[data-testid=session-row]')");
		await page.click("[data-testid=appearance-field]");
		await page.waitFor("document.querySelector('.field-canvas')");
		await page.eval(`(${instrument.toString()})();`);
		await page.eval(`(() => {
			document.documentElement.dataset.weather = "seed:13";
			const selector = document.querySelector("[data-testid=atmosphere]");
			selector.value = "${mode}";
			selector.dispatchEvent(new Event("change", {bubbles:true}));
		})()`);
		await page.waitFor("window.sample().cpu.length >= 332", 35_000);
		const actual = await page.eval("document.querySelector('.field-layer').dataset.atmosphere");
		if (actual !== mode || page.seen.problems.length) throw new Error(`Could not measure ${mode} cleanly`);
		const { cpu, gpu, cadence, disjoint } = await page.eval("window.sample()");
		console.log(mode, { cpu: report(cpu), gpu: report(gpu), cadence: report(cadence), disjoint });
		await page.close();
	}
} finally {
	await browser.close();
	await stopServers();
	removeTempRoots((root) => rmSync(root, { recursive: true, force: true }));
}
