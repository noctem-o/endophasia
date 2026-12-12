import { skyRenderer } from "../src/develop/tempest/renderer.ts";
import { layers } from "./layers.ts";

declare const __PLATES__: Record<string, Record<string, string>>;
const plates = __PLATES__;
const view = document.querySelector<HTMLSelectElement>("#scene")!;
const image = document.querySelector<HTMLImageElement>("#plate")!;
const choices = document.querySelector<HTMLElement>("#variants")!;
let variant = "F";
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
	if (view.value || document.hidden || forced.matches || !sky) return;
	sky.draw(
		t,
		reduced.matches,
		Number(input("cover").value) / 100,
		Number(input("rain").value) / 100,
		light ? 0.88 : 0,
	);
}
function tick(now: number) {
	if (reduced.matches || forced.matches || document.hidden) return refresh();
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
	if (view.value) return;
	input("play").textContent = playing ? "Pause" : "Play";
	input("peak").textContent = light ? "Clear light" : "Hold light";
	input("peak").disabled = input("play").disabled = reduced.matches;
	draw();
	if (playing && !document.hidden && !forced.matches) frame = requestAnimationFrame(tick);
}
function size() {
	if (view.value || !sky) return;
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
	t = Math.min(43200, Math.max(0, Number(clock.value)));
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
function selectPlate(next: string) {
	const src = plates[view.value]?.[next];
	if (!src) return;
	variant = next;
	image.src = src;
	output.textContent = "Studio still · A–F to compare";
	for (const button of choices.querySelectorAll("button"))
		button.setAttribute("aria-pressed", String(button.value === next));
}
if (Object.keys(plates).length) {
	input("views").hidden = false;
	for (const name of Object.keys(plates)) view.add(new Option(name, name));
	for (const name of ["A Original", "B Moon", "C Falloff", "D Both", "E Distance", "F Refined"]) {
		const button = document.createElement("button");
		button.textContent = name;
		button.value = name[0]!;
		button.onclick = () => selectPlate(button.value);
		choices.append(button);
	}
	view.onchange = () => {
		aside.toggleAttribute("data-proof", !!view.value);
		canvas.hidden = !!view.value;
		choices.hidden = !view.value;
		image.hidden = !view.value;
		if (view.value) {
			cancelAnimationFrame(frame);
			selectPlate(variant);
		} else size();
	};
}
input("restore").onclick = input("hide").onclick = toggle;
addEventListener("keydown", (event) => {
	if (view.value && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && /^[a-f]$/i.test(event.key)) {
		event.preventDefault();
		selectPlate(event.key.toUpperCase());
	}
	if (event.key === "h" && !event.repeat && !(event.target instanceof HTMLInputElement)) toggle();
	if (event.key === "Escape" && aside.hidden) toggle();
});
addEventListener("resize", size);
document.addEventListener("visibilitychange", refresh);
reduced.addEventListener("change", refresh);
forced.addEventListener("change", refresh);
initialise();
