import {
	advanceStorm,
	createStorm,
	createWind,
	mulberry32,
	type Stroke,
	strokeEnd,
	strokeLevel,
} from "../../model/weather.ts";
import { airflow, stormTime } from "./climate.ts";
import { drops, streaks } from "./rain.ts";
import { bank, composition, screen } from "./sky.ts";

const CLOUD_HZ = 30 / 16;

function surface(canvas: HTMLCanvasElement) {
	const gl = canvas.getContext("webgl2", {
		antialias: false,
		depth: false,
		stencil: false,
		alpha: false,
		failIfMajorPerformanceCaveat: true,
	});
	if (!gl) throw new Error("WebGL2 unavailable");
	return gl;
}

export function skyRenderer(canvas: HTMLCanvasElement, seed: number, clouds = bank) {
	const gl = surface(canvas);
	const owned: (() => void)[] = [];
	function dispose() {
		for (const release of owned.splice(0).reverse()) release();
	}
	function program(vertex: string, fragment: string) {
		const p = gl.createProgram();
		if (!p) throw new Error("Program unavailable");
		owned.push(() => gl.deleteProgram(p));
		for (const [index, source] of [vertex, fragment].entries()) {
			const shader = gl.createShader(index === 0 ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER);
			if (!shader) throw new Error("Shader unavailable");
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			gl.attachShader(p, shader);
			gl.deleteShader(shader);
		}
		gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("Could not link sky program");
		const locations = new Map<string, WebGLUniformLocation | null>();
		const loc = (name: string) => {
			if (!locations.has(name)) locations.set(name, gl.getUniformLocation(p, name));
			return locations.get(name)!;
		};
		return { use: () => gl.useProgram(p), loc };
	}
	try {
		const cloud = program(screen, clouds);
		const show = program(screen, composition);
		const rain = program(streaks, drops);
		const noise = gl.createTexture();
		if (!noise) throw new Error("Texture unavailable");
		owned.push(() => gl.deleteTexture(noise));
		gl.activeTexture(gl.TEXTURE3);
		gl.bindTexture(gl.TEXTURE_3D, noise);
		gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		const rng = mulberry32(seed ^ 0x2545f491);
		const bytes = new Uint8Array(64 ** 3);
		for (let i = 0; i < bytes.length; ++i) bytes[i] = rng() * 256;
		gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
		const buffers = [0, 1, 2].map((unit) => {
			const target = gl.createFramebuffer();
			const tex = gl.createTexture();
			owned.push(() => {
				gl.deleteFramebuffer(target);
				gl.deleteTexture(tex);
			});
			if (!tex || !target) throw new Error("Sky buffer unavailable");
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(gl.TEXTURE_2D, tex);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			return { target, tex, unit, at: -1, columns: 0 };
		});
		let w = 0,
			h = 0,
			aspect = 1;
		function resize(width: number, height: number, economy = false) {
			aspect = width / height;
			const ratio =
				Math.min(1, 4096 / width, 4096 / height, Math.sqrt(4_000_000 / (width * height))) * (economy ? 0.65 : 1);
			canvas.width = Math.max(1, Math.min(4096, Math.floor(width * ratio)));
			canvas.height = Math.max(1, Math.min(4096, Math.floor(height * ratio)));
			const cloudRatio = Math.min(0.5, Math.sqrt((economy ? 170_000 : 420_000) / (canvas.width * canvas.height)));
			w = Math.ceil(canvas.width * cloudRatio);
			h = Math.ceil(canvas.height * cloudRatio);
			if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height)
				throw new Error("Drawing surface unavailable");
			for (const buffer of buffers) {
				buffer.at = -1;
				gl.activeTexture(gl.TEXTURE0 + buffer.unit);
				gl.bindTexture(gl.TEXTURE_2D, buffer.tex);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.target);
				gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, buffer.tex, 0);
				if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE || gl.getError() !== gl.NO_ERROR)
					throw new Error("Incomplete sky");
			}
		}
		const wind = createWind(mulberry32(seed ^ 0x7f4a7c15));
		let random = mulberry32(seed);
		let storm = createStorm(random);
		let strokes: Stroke[] = [];
		let lastCover = 0;
		const draw = (time: number, still = false, cover = 0, rainScale = 1, peak = 0) => {
			const lightningTime = stormTime(time);
			if (lightningTime < storm.t) {
				random = mulberry32(seed);
				storm = createStorm(random);
				strokes = [];
			}
			while (lightningTime - storm.t > 1e-8) {
				for (const next of advanceStorm(storm, Math.min(1 / 30, lightningTime - storm.t), random)) {
					next.flicker = 0;
					strokes.push(next);
				}
			}
			strokes = strokes.filter((s) => strokeEnd(s) > lightningTime);
			if (still) strokes.length = 0;
			const frame = time * CLOUD_HZ;
			const index = Math.floor(frame);
			const first = index % buffers.length;
			const second = (index + 1) % buffers.length;
			cloud.use();
			gl.uniform1i(cloud.loc("weather"), 3);
			gl.uniform1f(cloud.loc("aspect"), aspect);
			gl.viewport(0, 0, w, h);
			gl.enable(gl.SCISSOR_TEST);
			for (let offset = 0; offset < buffers.length; offset++) {
				const at = index + offset;
				const buffer = buffers[at % buffers.length]!;
				if (buffer.at !== at || lastCover !== cover) buffer.columns = 0;
				buffer.at = at;
				if (offset === 2 && still) continue;
				const end = offset === 2 ? Math.ceil(w * Math.min(1, frame - index + CLOUD_HZ / 30)) : w;
				if (end <= buffer.columns) continue;
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.target);
				gl.scissor(buffer.columns, 0, end - buffer.columns, h);
				const sample = at / CLOUD_HZ;
				const flow = airflow(wind, sample);
				gl.uniform1f(cloud.loc("t"), sample);
				gl.uniform3f(cloud.loc("breeze"), flow.shift, flow.slope, flow.density);
				gl.uniform1f(cloud.loc("cover"), cover + 0.078 * Math.sin(sample / 127) + 0.046 * Math.sin(sample / 55.75));
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				buffer.columns = end;
			}
			gl.disable(gl.SCISSOR_TEST);
			lastCover = cover;
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, canvas.width, canvas.height);
			let x = 0.27,
				y = 0.71,
				spread = 0.32,
				level = peak;
			for (const s of strokes) {
				const k = strokeLevel(s, lightningTime);
				if (k <= level) continue;
				level = k;
				x = (s.ax + s.bx) * 0.5;
				y = 0.71 - (s.ay + s.by) * 0.46;
				spread = s.spread * 1.32;
			}
			if (still) level = 0;
			show.use();
			gl.uniform1i(show.loc("a"), first);
			gl.uniform1i(show.loc("b"), second);
			gl.uniform1f(show.loc("blend"), frame - index);
			gl.uniform1f(show.loc("aspect"), aspect);
			gl.uniform4f(show.loc("flash"), x, y, spread, level);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			if (!still && rainScale > 0) {
				const flow = airflow(wind, time);
				const epoch = Math.floor(time / 128) * 128;
				rain.use();
				gl.uniform2f(rain.loc("clock"), time - epoch, epoch);
				gl.uniform1f(rain.loc("aspect"), aspect);
				gl.uniform3f(rain.loc("breeze"), flow.shift, flow.slope, flow.density * rainScale);
				gl.uniform4f(rain.loc("flash"), x, y, spread, level);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
				gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.min(4600, Math.round(1900 * aspect)));
				gl.disable(gl.BLEND);
			}
			return level;
		};
		return {
			draw,
			resize,
			dispose,
			quench: () => {
				strokes.length = 0;
			},
		};
	} catch (error) {
		dispose();
		if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
		throw error;
	}
}
