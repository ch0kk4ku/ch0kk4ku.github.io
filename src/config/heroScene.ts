export type HeroSceneMode = "normal" | "fireworks";

// Set to "fireworks" to enable the layered homepage banner on the next build.
export const heroSceneMode: HeroSceneMode = "fireworks";

export interface HeroFireworksSettings {
	launchesPerSecond: number;
	// Burst height as a percentage of the banner, measured from the bottom.
	heightMin: number;
	heightMax: number;
	particles: number;
	size: number;
	hueMin: number;
	hueMax: number;
	speed: number;
	traceLength: number;
	trailFade: number;
	particleDecay: number;
}

export const heroFireworks: HeroFireworksSettings = {
	launchesPerSecond: 1,
	heightMin: 55,
	heightMax: 80,
	particles: 48,
	size: 10,
	hueMin: 15,
	hueMax: 58,
	speed: 4,
	traceLength: 3,
	trailFade: 40,
	particleDecay: 96,
};
