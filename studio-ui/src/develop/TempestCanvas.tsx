import { type ReactElement, useEffect, useRef } from "react";
import { skyRenderer } from "./tempest/renderer.ts";

export default function TempestCanvas({
	paused,
	onUnavailable,
}: {
	paused: boolean;
	onUnavailable(failed: true): void;
}): ReactElement {
	const ref = useRef<HTMLCanvasElement>(null);
	const stopped = useRef(paused);
	const refresh = useRef<(() => void) | null>(null);

	useEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		const reduced = matchMedia("(prefers-reduced-motion: reduce)");
		const forced = matchMedia("(forced-colors: active)");
		const control = document.documentElement.dataset.weather ?? "";
		const manual = /(?:^|,)clock:manual(?:,|$)/.test(control);
		const seeded = /(?:^|,)seed:(\d+)/.exec(control);
		const seed = (seeded ? Number(seeded[1]) : Math.random() * 0x100000000) >>> 0;
		let scene: ReturnType<typeof skyRenderer> | undefined;
		let closed = false;
		let frame = 0;
		let last = 0;
		let time = 0;
		let frames = 0;
		let debt = 0;
		let economy = false;
		let width = 0;
		let height = 0;

		const stop = () => {
			if (frame) cancelAnimationFrame(frame);
			frame = last = debt = 0;
		};
		const fail = () => {
			if (closed) return;
			stop();
			closed = true;
			onUnavailable(true);
		};
		const hidden = () => document.hidden || forced.matches;
		const still = () => reduced.matches || stopped.current;
		const draw = () => {
			const level = scene!.draw(time, still());
			frames++;
			if (manual || still() || frames % 15 === 1) {
				canvas.dataset.frames = String(frames);
				canvas.dataset.level = level.toFixed(3);
			}
		};
		const tick = (now: number) => {
			frame = 0;
			if (closed || hidden() || still()) return;
			const elapsed = last === 0 ? 0 : now - last;
			if (elapsed >= 1000 / 30 - 1) {
				debt = Math.max(0, debt + (elapsed > 75 ? 1 : -1));
				if (debt >= 24) {
					if (economy) return fail();
					economy = true;
					width = 0;
					refresh.current?.();
					return;
				}
				time += Math.min(0.1, elapsed / 1000);
				try {
					draw();
				} catch {
					fail();
					return;
				}
				last = now;
			} else if (!last) last = now;
			frame = requestAnimationFrame(tick);
		};
		const update = () => {
			if (closed) return;
			stop();
			if (hidden()) {
				scene?.quench();
				canvas.dataset.state = "hidden";
				return;
			}
			try {
				const w = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio));
				const h = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio));
				scene ??= skyRenderer(canvas, seed);
				if (w !== width || h !== height) {
					width = w;
					height = h;
					scene.resize(width, height, economy);
				}
				draw();
				canvas.dataset.state = still() ? "still" : manual ? "manual" : "moving";
				if (!still() && !manual) frame = requestAnimationFrame(tick);
			} catch {
				fail();
			}
		};
		const step = (event: Event) => {
			if (closed || hidden() || still()) return;
			time += Math.min(600, Math.max(0, Number((event as CustomEvent<number>).detail) || 0));
			update();
		};
		const resize = new ResizeObserver(update);
		refresh.current = update;
		resize.observe(canvas);
		canvas.addEventListener("webglcontextlost", fail);
		document.addEventListener("visibilitychange", update);
		reduced.addEventListener("change", update);
		forced.addEventListener("change", update);
		if (manual) canvas.addEventListener("weather-step", step);
		return () => {
			closed = true;
			stop();
			refresh.current = null;
			resize.disconnect();
			canvas.removeEventListener("webglcontextlost", fail);
			canvas.removeEventListener("weather-step", step);
			document.removeEventListener("visibilitychange", update);
			reduced.removeEventListener("change", update);
			forced.removeEventListener("change", update);
			scene?.dispose();
			if (scene && !canvas.isConnected)
				canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
		};
	}, [onUnavailable]);

	useEffect(() => {
		stopped.current = paused;
		refresh.current?.();
	}, [paused]);

	return <canvas className="tempest-sky" ref={ref} data-state="loading" />;
}
