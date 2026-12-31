import { Fireworks } from "fireworks-js";
import { heroFireworks } from "@/config/heroScene";

export function startFireworks(container: HTMLElement): () => void {
	const settings = heroFireworks;
	const decay = (100 - settings.particleDecay) / 100;
	const fireworks = new Fireworks(container, {
		autoresize: false,
		intensity: 0,
		delay: { min: 1, max: 1 },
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
	fireworks.start();

	function launch(point: number): void {
		const { clientWidth: width, clientHeight: height } = container;
		if (!width || !height) return;
		const y = Math.round((height * (100 - settings.height)) / 100);
		const compact = width < 640;
		fireworks.updateOptions({
			rocketsPoint: { min: point, max: point },
			particles: compact ? Math.ceil(settings.particles * 0.65) : settings.particles,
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
	const timers = new Map<number, number>();
	const min = Math.min(settings.intervalMinMs, settings.intervalMaxMs);
	const max = Math.max(settings.intervalMinMs, settings.intervalMaxMs);
	function schedule(point: number, earliest: number): void {
		const delay = earliest + Math.random() * (max - earliest);
		timers.set(point, window.setTimeout(() => {
			launch(point);
			schedule(point, min);
		}, delay));
	}
	// Give each origin a random starting phase, then use the configured repeat range.
	for (const point of new Set(settings.launchPoints)) schedule(point, 220);
	return () => {
		for (const timer of timers.values()) window.clearTimeout(timer);
		timers.clear();
		resize.disconnect();
		fireworks.stop(true);
		container.replaceChildren();
	};
}
