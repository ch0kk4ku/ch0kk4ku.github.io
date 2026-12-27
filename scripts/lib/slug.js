/**
 * Convert titles and filenames to URL-friendly slugs.
 *
 * Chinese characters are transliterated to pinyin, as in `pnpm new-post`:
 *   "测试文章名称" (sample Chinese post title) -> "ce-shi-wen-zhang-ming-cheng"
 *   "TSCTF-J2026 Writeup" -> "tsctf-j2026-writeup"
 */
import { pinyin } from "pinyin-pro";

const HAN = /[\u4e00-\u9fff]/;

/** Slugify one path segment: transliterate Chinese and keep only ASCII letters, digits, and hyphens. */
export function slugifySegment(segment) {
	if (!HAN.test(segment)) {
		return segment
			.toLowerCase()
			.replace(/[^a-z0-9-]/g, "-")
			.replace(/-+/g, "-")
			.replace(/^-|-$/g, "");
	}

	const parts = [];
	let buffer = "";
	for (const char of segment) {
		if (HAN.test(char)) {
			if (buffer) {
				parts.push(buffer);
				buffer = "";
			}
			parts.push(pinyin(char, { toneType: "none", type: "array" })[0]);
		} else {
			buffer += char;
		}
	}
	if (buffer) parts.push(buffer);

	return parts
		.join("-")
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

/** Slugify a full path while preserving its slash-separated structure. */
export function slugifyPath(pathLike) {
	return pathLike
		.split("/")
		.map((segment) => slugifySegment(segment))
		.filter(Boolean)
		.join("/");
}
