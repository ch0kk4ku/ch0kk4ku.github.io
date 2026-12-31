export type HeroSceneMode = "normal" | "fireworks";

// Set to "fireworks" to enable the layered homepage banner on the next build.
export const heroSceneMode: HeroSceneMode = "fireworks";

export interface HeroFireworksSettings {
	launchPoints: number[];
	intervalMinMs: number;
	intervalMaxMs: number;
	height: number;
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
	launchPoints: [26, 68, 43, 50, 76, 33, 14, 85],
	intervalMinMs: 2400,
	intervalMaxMs: 5300,
	height: 70,
	particles: 48,
	size: 5,
	hueMin: 15,
	hueMax: 58,
	speed: 10,
	traceLength: 3,
	trailFade: 50,
	particleDecay: 96,
};
