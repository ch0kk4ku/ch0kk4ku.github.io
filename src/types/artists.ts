/**
 * Data for the artist card gallery.
 * `pnpm artists` runs scripts/fetch-artists.mjs to generate src/data/artists.json.
 * You can edit song picks by hand; subsequent fetches preserve those edits.
 */
export type ArtistEntry = {
	key: string; // Stable identifier that also names the image file.
	name: string; // Display name, e.g. DAZBEE.
	alias: string; // Alternate name used as the card subtitle, e.g. Vae or Xiaogang.
	photo: string; // Image path under public, e.g. /artists/xu-song.webp.
	artistId: number; // Artist ID on the music platform.
	picks: string[]; // Recommended tracks shown on the back of the card.
};
