type StartEffect = (container: HTMLElement) => () => void;

const effects: Readonly<Partial<Record<string, () => Promise<StartEffect>>>> = {
	fireworks: async () => (await import("./fireworks")).startFireworks,
};

class HeroSceneElement extends HTMLElement {
	connectedCallback(): void {
		this.cleanup?.();
		const mode = this.dataset.mode ?? "";
		const loadEffect = Object.hasOwn(effects, mode) ? effects[mode] : undefined;
		const source = this.dataset.foreground;
		const particles = this.querySelector<HTMLElement>("[data-hero-particles]");
		if (!loadEffect || !source || !particles) return;

		const motion = matchMedia("(prefers-reduced-motion: reduce)");
		let inView = false;
		let stop: (() => void) | undefined;
		let generation = 0;
		let loading = false;
		const foreground = new Image();
		foreground.alt = "";
		foreground.dataset.heroForeground = "";
		const canPlay = () =>
			this.isConnected &&
			inView &&
			Boolean(this.clientWidth && this.clientHeight) &&
			!motion.matches &&
			document.visibilityState === "visible";

		const deactivate = () => {
			generation++;
			loading = false;
			stop?.();
			stop = undefined;
			foreground.remove();
		};

		const sync = async () => {
			if (!canPlay()) {
				deactivate();
				return;
			}
			if (stop || loading) return;
			loading = true;
			const run = ++generation;
			try {
				if (!foreground.hasAttribute("src")) foreground.src = source;
				await foreground.decode();
				if (run !== generation || !canPlay()) return;
				const start = await loadEffect();
				if (run !== generation || !canPlay()) return;
				if (!foreground.isConnected) this.append(foreground);
				stop = start(particles);
			} catch {
				if (run === generation) {
					foreground.remove();
					particles.replaceChildren();
				}
			} finally {
				if (run === generation) loading = false;
			}
		};

		const observer = new IntersectionObserver(([entry]) => {
			inView = Boolean(entry?.isIntersecting);
			void sync();
		});
		observer.observe(this);
		motion.addEventListener("change", sync);
		document.addEventListener("visibilitychange", sync);
		this.cleanup = () => {
			observer.disconnect();
			motion.removeEventListener("change", sync);
			document.removeEventListener("visibilitychange", sync);
			deactivate();
		};
	}

	private cleanup?: () => void;

	disconnectedCallback(): void {
		this.cleanup?.();
		this.cleanup = undefined;
	}
}

if (!customElements.get("firefly-hero-scene")) {
	customElements.define("firefly-hero-scene", HeroSceneElement);
}
