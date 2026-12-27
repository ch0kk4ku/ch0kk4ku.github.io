/**
 * Shared post index for link validation and link mapping during import.
 *
 * The theme's remark-wiki-link plugin resolves links by file path or frontmatter.slug,
 * not by title. Keep two indexes:
 *   - bySlug: valid link targets (file paths or declared slugs).
 *   - byTitle: maps titles to slugs; titles cannot be used directly as link targets.
 */
import fs from "node:fs";
import path from "node:path";

const POSTS_DIR = path.resolve("src/content/posts");

/** Strip bracketed prefixes, lowercase, and remove punctuation and spaces for loose matching. */
export function normalizeKey(value) {
	return String(value)
		.replace(/^[（(【[]\s*[^）)】\]]{1,12}\s*[）)】\]]\s*/, "")
		.toLowerCase()
		.replace(/[\s\-_·.,，。!！?？:：;；'"`"''()（）[\]【】<>《》/\\|#]/g, "");
}

function readFrontmatterField(text, key) {
	const m = text.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
	if (!m) return "";
	return m[1].trim().replace(/^["']|["']$/g, "");
}

/** Build the post indexes. */
export function buildPostsIndex() {
	if (!fs.existsSync(POSTS_DIR))
		return { posts: [], bySlug: new Map(), byTitle: new Map() };

	const files = fs
		.readdirSync(POSTS_DIR, { recursive: true })
		.filter((f) => typeof f === "string" && /\.(md|mdx)$/i.test(f))
		.map((f) => String(f).split(path.sep).join("/"));

	const posts = files.map((rel) => {
		const full = path.join(POSTS_DIR, rel);
		const text = fs.readFileSync(full, "utf8");
		const declaredSlug = readFrontmatterField(text, "slug");
		const contentPath = rel.replace(/\.(md|mdx)$/i, "");
		const slug = declaredSlug || contentPath;
		return {
			rel,
			full,
			slug,
			title: readFrontmatterField(text, "title"),
			text,
		};
	});

	const bySlug = new Map();
	const byTitle = new Map();
	for (const p of posts) {
		bySlug.set(p.slug.toLowerCase(), p);
		// Match the basename alone as well, like Obsidian's name lookup.
		const base = p.slug.split("/").pop() ?? p.slug;
		bySlug.set(base.toLowerCase(), p);
		if (p.title) {
			byTitle.set(p.title.toLowerCase(), p);
			const nk = normalizeKey(p.title);
			if (nk) byTitle.set(nk, p);
		}
		const nkRel = normalizeKey(p.slug);
		if (nkRel) byTitle.set(nkRel, p);
	}
	return { posts, bySlug, byTitle };
}

/** Parse the contents of [[target#heading|alias]]. */
export function parseWikiTarget(inner) {
	const [targetWithAnchor, ...rest] = inner.split("|");
	const alias = rest.join("|").trim();
	const [target, ...anchorParts] = targetWithAnchor.split("#");
	return {
		target: target.trim(),
		anchor: anchorParts.join("#").trim(),
		alias,
	};
}

/** Resolve a link target using an explicit mapping, a slug, or a normalized title. */
export function resolveTarget(index, target, explicitMap) {
	if (explicitMap?.has(target.toLowerCase())) {
		return {
			post: index.bySlug.get(explicitMap.get(target.toLowerCase())),
			via: "映射表",
		};
	}
	const direct = index.bySlug.get(target.toLowerCase());
	if (direct) return { post: direct, via: "slug" };

	const byTitle = index.byTitle.get(target.toLowerCase());
	if (byTitle) return { post: byTitle, via: "标题" };

	const nk = normalizeKey(target);
	const byNorm = index.byTitle.get(nk);
	if (byNorm) return { post: byNorm, via: "标题(模糊)" };

	return { post: null, via: "" };
}

/**
 * Match existing posts by body content to recognize renamed notes.
 *
 * In Obsidian, note titles come from filenames. Renaming a file can make title
 * matching fail even when its body is mostly unchanged.
 *
 * Compare sets of normalized body lines, excluding blank lines, image lines, and frontmatter.
 * Divide the number of shared lines by the size of the smaller set to tolerate additions and deletions.
 * In testing, the same post scored 100% and other posts scored below 5%.
 */
export function bodyLinesOf(text) {
	const body = String(text ?? "").replace(/^---[\s\S]*?\n---\r?\n?/, "");
	const set = new Set();
	for (const raw of body.split(/\r?\n/)) {
		const line = raw.trim().toLowerCase();
		if (line.length < 6) continue;
		// Ignore image lines because import rewrites them, e.g. ![[a.png]] → ![](/assets/.../01-a.png).
		if (/^!\[/.test(line)) continue;
		set.add(line);
	}
	return set;
}

export function findPostByContent(index, text, options = {}) {
	const threshold = options.threshold ?? 0.55;
	const minLines = options.minLines ?? 8;

	const mine = bodyLinesOf(text);
	if (mine.size < minLines) return null; // Too few lines for a reliable comparison.

	let best = null;
	let bestScore = 0;
	for (const p of index.posts) {
		const theirs = bodyLinesOf(p.text);
		if (theirs.size < minLines) continue;
		let inter = 0;
		for (const line of mine) if (theirs.has(line)) inter += 1;
		const score = inter / Math.min(mine.size, theirs.size);
		if (score > bestScore) {
			bestScore = score;
			best = p;
		}
	}
	if (!best || bestScore < threshold) return null;
	return { post: best, score: bestScore };
}

/**
 * Find an existing post by title to recognize a renamed note.
 *
 * Renaming an Obsidian note changes its filename and the derived slug.
 * A matching post title can still identify the original post on reimport.
 *
 * Return a post only when the match is unique; return null rather than guessing.
 */
export function findPostByTitle(index, title) {
	const wanted = String(title ?? "").trim();
	if (!wanted) return null;

	// 1) Exact title match, ignoring case.
	const exact = index.posts.filter(
		(p) => p.title && p.title.toLowerCase() === wanted.toLowerCase(),
	);
	if (exact.length === 1) return exact[0];
	if (exact.length > 1) return null;

	// 2) Match after normalization, ignoring spaces, punctuation, and bracket variants.
	const nk = normalizeKey(wanted);
	if (!nk) return null;
	const fuzzy = index.posts.filter((p) => {
		const byTitle = p.title ? normalizeKey(p.title) : "";
		const bySlug = normalizeKey(p.slug);
		return byTitle === nk || bySlug === nk;
	});
	return fuzzy.length === 1 ? fuzzy[0] : null;
}
