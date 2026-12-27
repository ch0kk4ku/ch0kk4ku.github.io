import artistsData from "@/data/artists.json";
import type { ArtistGalleryConfig } from "../types/artistGalleryConfig";

// Gallery of artists I often listen to, shown on the About page.
export const artistGalleryConfig: ArtistGalleryConfig = {
	// Set to true to show the gallery. Disabling it keeps the component and data intact.
	enable: false,

	// Leave blank to hide the heading row.
	title: "常听音乐人",

	// Hint displayed to the right of the heading.
	note: "轻点卡片翻面，看看我常听什么",

	// `pnpm artists` fetches and updates artist details and song picks in src/data/artists.json.
	// You can edit `picks` by hand; refreshing the data preserves those edits.
	// To show fewer artists, remove their entries from artists.json.
	data: artistsData,
};
