import {
	advanceStorm,
	createStorm,
	createWind,
	mulberry32,
	rainDensityAt,
	type Stroke,
	strokeEnd,
	strokeLevel,
	windAt,
} from "../src/model/weather.ts";
import { drops, streaks } from "./rain.ts";
import { bank, composition, screen } from "./sky.ts";

export function skyRenderer(canvas: HTMLCanvasElement, seed: number, clouds = bank) {
	const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, alpha: false });
	if (!gl) throw new Error("WebGL2 unavailable");
	const owned: (() => void)[] = [];
	function dispose() {
		for (const release of owned.splice(0).reverse()) release();
	}
	function program(vertex: string, fragment: string) {
		const p = gl!.createProgram()!;
		owned.push(() => gl!.deleteProgram(p));
		for (const [index, source] of [vertex, fragment].entries()) {
			const shader = gl!.createShader(index === 0 ? gl!.VERTEX_SHADER : gl!.FRAGMENT_SHADER)!;
			gl!.shaderSource(shader, source);
			gl!.compileShader(shader);
			gl!.attachShader(p, shader);
			gl!.deleteShader(shader);
		}
		gl!.linkProgram(p);
		if (!gl!.getProgramParameter(p, gl!.LINK_STATUS))
			throw new Error(
				gl!
					.getAttachedShaders(p)!
					.map((s) => gl!.getShaderInfoLog(s))
					.join("\n") + gl!.getProgramInfoLog(p),
			);
		const locations = new Map<string, WebGLUniformLocation | null>();
		function loc(name: string) {
			if (!locations.has(name)) locations.set(name, gl!.getUniformLocation(p, name));
			return locations.get(name)!;
		}
		return { use: () => gl!.useProgram(p), loc };
	}
	try {
		const cloud = program(screen, clouds);
		const show = program(screen, composition);
		const rain = program(streaks, drops);
		const noise = gl.createTexture();
		owned.push(() => gl.deleteTexture(noise));
		gl.activeTexture(gl.TEXTURE2);
		gl.bindTexture(gl.TEXTURE_3D, noise);
		gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		const rng = mulberry32(seed ^ 0x2545f491);
		const bytes = new Uint8Array(64 ** 3);
		for (let i = 0; i < bytes.length; ++i) bytes[i] = rng() * 256;
		gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
		const buffers = [0, 1].map((unit) => {
			const target = gl.createFramebuffer()!;
			const tex = gl.createTexture()!;
			owned.push(() => {
				gl.deleteFramebuffer(target);
				gl.deleteTexture(tex);
			});
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			return { target, tex, unit, at: -1 };
		});
		let w = 0,
			h = 0,
			aspect = 1;
		function resize(width: number, height: number, scale = 1) {
			aspect = width / height;
			const ratio = Math.min(1, Math.sqrt(4_000_000 / (width * height))) * scale;
			canvas.width = Math.max(1, Math.min(4096, Math.floor(width * ratio)));
			canvas.height = Math.max(1, Math.min(4096, Math.floor(height * ratio)));
			w = Math.ceil(canvas.width * 0.46);
			h = Math.ceil(canvas.height * 0.46);
			for (const buffer of buffers) {
				buffer.at = -1;
				gl!.activeTexture(gl!.TEXTURE0 + buffer.unit);
				gl!.bindTexture(gl!.TEXTURE_2D, buffer.tex);
				gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA8, w, h, 0, gl!.RGBA, gl!.UNSIGNED_BYTE, null);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, buffer.target);
				gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, buffer.tex, 0);
				if (
					gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) !== gl!.FRAMEBUFFER_COMPLETE ||
					gl!.getError() !== gl!.NO_ERROR
				)
					throw new Error("Incomplete sky");
			}
		}
		const wind = createWind(mulberry32(seed ^ 0x7f4a7c15));
		let random = mulberry32(seed);
		let storm = createStorm(random);
		let strokes: Stroke[] = [];
		let lastCover = 0;
		const draw = (time: number, still = false, cover = 0, rainScale = 1, peak = 0) => {
			if (time < storm.t) {
				random = mulberry32(seed);
				storm = createStorm(random);
				strokes = [];
			}
			while (time - storm.t > 1e-8) strokes.push(...advanceStorm(storm, Math.min(1 / 30, time - storm.t), random));
			strokes = strokes.filter((s) => strokeEnd(s) > time);
			const frame = time * 5;
			const index = Math.floor(frame);
			const first = index % 2;
			cloud.use();
			gl.uniform1i(cloud.loc("weather"), 2);
			gl.uniform1f(cloud.loc("aspect"), aspect);
			gl.viewport(0, 0, w, h);
			for (const buffer of buffers) {
				const at = index + (buffer.unit === first ? 0 : 1);
				if (buffer.at === at && lastCover === cover) continue;
				buffer.at = at;
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.target);
				gl.uniform1f(cloud.loc("t"), at / 5);
				gl.uniform1f(cloud.loc("cover"), cover + 0.078 * Math.sin(at / 635) + 0.046 * Math.sin(at / 279));
				gl.drawArrays(gl.TRIANGLES, 0, 3);
			}
			lastCover = cover;
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, canvas.width, canvas.height);
			let x = 0.27,
				y = 0.71,
				spread = 0.32,
				level = peak;
			for (const s of strokes) {
				const k = strokeLevel(s, time);
				if (k <= level) continue;
				level = k;
				x = (s.ax + s.bx) * 0.5;
				y = 0.86 - (s.ay + s.by) * 0.57;
				spread = s.spread * 1.32;
			}
			if (still) level = 0;
			show.use();
			gl.uniform1i(show.loc("a"), first);
			gl.uniform1i(show.loc("b"), 1 - first);
			gl.uniform1f(show.loc("blend"), frame - index);
			gl.uniform1f(show.loc("aspect"), aspect);
			gl.uniform4f(show.loc("flash"), x, y, spread, level);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			if (!still && rainScale > 0) {
				rain.use();
				gl.uniform1f(rain.loc("t"), time);
				gl.uniform1f(rain.loc("aspect"), aspect);
				gl.uniform1f(rain.loc("rain"), rainDensityAt(wind, time) * rainScale);
				gl.uniform1f(rain.loc("wind"), windAt(wind, time));
				gl.uniform4f(rain.loc("flash"), x, y, spread, level);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
				gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.min(4600, Math.round(1900 * aspect)));
				gl.disable(gl.BLEND);
			}
			return level;
		};
		return { draw, resize, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
