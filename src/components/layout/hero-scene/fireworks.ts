import { Fireworks } from "fireworks-js";
import { heroFireworks } from "@/config/heroScene";

export function startFireworks(container: HTMLElement): () => void {
	const settings = heroFireworks;
	const rate = settings.launchesPerSecond;
	if (!Number.isInteger(rate) || rate < 1 || rate > 6) return () => {};
	const slotMs = 1000 / rate;
	const clampHeight = (height: number) => Math.max(50, Math.min(95, height));
	const heightMin = clampHeight(Math.min(settings.heightMin, settings.heightMax));
	const heightMax = clampHeight(Math.max(settings.heightMin, settings.heightMax));
	const decay = (100 - settings.particleDecay) / 100;
	const fireworks = new Fireworks(container, {
		autoresize: false,
		intensity: 0,
		// Only launch rockets from the timer below.
		delay: { min: 1_000_000, max: 1_000_000 },
		sound: { enabled: false },
		mouse: { click: false, move: false },
		hue: { min: settings.hueMin, max: settings.hueMax },
		traceSpeed: settings.speed,
		traceLength: settings.traceLength,
		opacity: settings.trailFade / 100,
		decay: { min: decay, max: decay },
		brightness: { min: 62, max: 82 },
		flickering: 0,
	});

	function launch(): void {
		const { clientWidth: width, clientHeight: height } = container;
		if (!width || !height) return;
		const point = 12 + Math.floor(Math.random() * 77);
		const burstHeight = heightMin + Math.random() * (heightMax - heightMin);
		const y = Math.round((height * (100 - burstHeight)) / 100);
		const compact = width < 640;
		fireworks.updateOptions({
			rocketsPoint: { min: point, max: point },
			particles: compact
				? Math.ceil(settings.particles * 0.65)
				: settings.particles,
			friction: (compact ? 0.82 : 0.875) + settings.size * 0.009,
			explosion: Math.max(2, Math.round(settings.size * (compact ? 0.7 : 1))),
		});
		// v2.10.8 samples X from [x, width - 2*x] and Y from [y, height/2].
		// Collapse both intervals; launch() captures the target synchronously.
		const x = Math.round((width * point) / 100);
		fireworks.updateBoundaries({ x, width: x * 3, y, height: y * 2 });
		fireworks.launch();
	}

	const resize = new ResizeObserver(() => {
		fireworks.clear();
		fireworks.updateSize();
	});
	resize.observe(container);
	const pending = new Set<number>();
	function schedule(callback: () => void, delay: number): void {
		const timer = window.setTimeout(() => {
			pending.delete(timer);
			callback();
		}, delay);
		pending.add(timer);
	}
	function scheduleSecond(): void {
		// Randomize within slots to preserve the rate without clustering every launch.
		for (let i = 0; i < rate; i++) {
			schedule(launch, (i + Math.random()) * slotMs);
		}
		schedule(scheduleSecond, 1000);
	}
	scheduleSecond();
	return () => {
		for (const timer of pending) window.clearTimeout(timer);
		pending.clear();
		resize.disconnect();
		fireworks.stop(true);
		container.replaceChildren();
	};
}
