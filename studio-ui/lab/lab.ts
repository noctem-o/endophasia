import { skyRenderer } from "../src/develop/tempest/renderer.ts";
import { layers } from "./layers.ts";

const canvas = document.querySelector("canvas")!;
const output = document.querySelector("output")!;
const aside = document.querySelector("aside")!;
const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const clock = input("clock");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const forced = matchMedia("(forced-colors: active)");
let playing = !reduced.matches;
let light = false;
let t = 0;
let last = 0;
let frame = 0;
let sky: ReturnType<typeof skyRenderer>;
function draw() {
	if (document.hidden || forced.matches) return;
	sky.draw(
		t,
		reduced.matches,
		Number(input("cover").value) / 100,
		Number(input("rain").value) / 100,
		light ? 0.88 : 0,
	);
}
function tick(now: number) {
	if (!last || now - last >= 32) {
		if (last) t += Math.min(0.1, (now - last) / 1000);
		last = now;
		clock.value = t.toFixed(3);
		draw();
	}
	frame = requestAnimationFrame(tick);
}
function refresh() {
	cancelAnimationFrame(frame);
	last = 0;
	if (reduced.matches) playing = light = false;
	input("play").textContent = playing ? "Pause" : "Play";
	input("peak").textContent = light ? "Clear light" : "Hold light";
	input("peak").disabled = input("play").disabled = reduced.matches;
	draw();
	if (playing && !document.hidden && !forced.matches) frame = requestAnimationFrame(tick);
}
function size() {
	sky.resize(innerWidth * devicePixelRatio, innerHeight * devicePixelRatio);
	output.textContent = `${canvas.width} × ${canvas.height}  ·  30 fps cap`;
	refresh();
}
function initialise() {
	sky?.dispose();
	try {
		sky = skyRenderer(
			canvas,
			Number(input("seed").value) >>> 0,
			input("mode").value === "Layers" ? layers : undefined,
		);
		size();
	} catch (error) {
		cancelAnimationFrame(frame);
		output.textContent = String(error);
	}
}
input("mode").onchange = input("seed").onchange = initialise;
clock.onfocus = () => {
	playing = false;
	refresh();
};
clock.onchange = () => {
	t = Math.min(3600, Math.max(0, Number(clock.value)));
	refresh();
};
input("play").onclick = () => {
	playing = !playing;
	light = false;
	refresh();
};
input("peak").onclick = () => {
	playing = false;
	light = !light;
	refresh();
};
input("cover").oninput = input("rain").oninput = draw;
function toggle() {
	aside.hidden = !aside.hidden;
	input("restore").hidden = !aside.hidden;
}
input("restore").onclick = input("hide").onclick = toggle;
addEventListener("keydown", (event) => {
	if (event.key === "h" && !event.repeat && !(event.target instanceof HTMLInputElement)) toggle();
	if (event.key === "Escape" && aside.hidden) toggle();
});
addEventListener("resize", size);
document.addEventListener("visibilitychange", refresh);
reduced.addEventListener("change", refresh);
forced.addEventListener("change", refresh);
initialise();
