import type { ArtistEntry } from "./artists";

/** Configuration for the About page's favorite artists gallery. */
export type ArtistGalleryConfig = {
	enable: boolean; // Whether to show the gallery.
	title?: string; // Leave blank to hide the heading.
	note?: string; // Hint displayed to the right of the heading.
	data: ArtistEntry[]; // Artist data from src/data/artists.json.
};
