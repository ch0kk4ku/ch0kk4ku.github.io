/**
 * Check that [[wiki links]] in posts point to existing posts.
 *
 * Usage:
 *   pnpm links              Check links and exit with status 1 if any are broken
 *   pnpm links --no-strict  Report broken links without failing
 *   pnpm links --orphans    Also list posts with no inbound links
 *
 * The theme's remark-wiki-link plugin silently renders unresolved links as plain text.
 * A typo in a slug, such as a missing hyphen, makes the link disappear without an error.
 */
import {
	buildPostsIndex,
	normalizeKey,
	parseWikiTarget,
	resolveTarget,
} from "./lib/posts-index.js";

const argv = process.argv.slice(2);
const noStrict = argv.includes("--no-strict");
const showOrphans = argv.includes("--orphans");

const index = buildPostsIndex();
if (index.posts.length === 0) {
	console.log("没有找到任何文章。");
	process.exit(0);
}

console.log(`共 ${index.posts.length} 篇文章\n`);

const IMAGE_EXT = /\.(png|jpe?g|webp|avif|gif|svg|bmp)$/i;
const wikiRe = /(!?)\[\[([^[\]\n]+)\]\]/g;

/** Compute edit distance for suggested link targets. */
function editDistance(a, b) {
	const m = a.length;
	const n = b.length;
	if (m === 0) return n;
	if (n === 0) return m;
	let prev = Array.from({ length: n + 1 }, (_, i) => i);
	for (let i = 1; i <= m; i += 1) {
		const cur = [i];
		for (let j = 1; j <= n; j += 1) {
			cur[j] = Math.min(
				prev[j] + 1,
				cur[j - 1] + 1,
				prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
		}
		prev = cur;
	}
	return prev[n];
}

/** Find the closest slug, allowing more edits for longer targets. */
function closestSlug(posts, target) {
	const t = normalizeKey(target);
	let best = null;
	let bestDist = Number.POSITIVE_INFINITY;
	for (const p of posts) {
		const d = editDistance(t, normalizeKey(p.slug));
		if (d < bestDist) {
			bestDist = d;
			best = p;
		}
	}
	if (!best) return null;
	const limit = Math.max(3, Math.ceil(t.length * 0.34));
	return bestDist <= limit ? { post: best, distance: bestDist } : null;
}

let totalLinks = 0;
let broken = 0;
const inbound = new Map(); // Lowercase slug -> inbound link count
for (const p of index.posts) inbound.set(p.slug.toLowerCase(), 0);

/** Scan by line number and skip fenced code blocks. */
for (const post of index.posts) {
	const lines = post.text.split(/\r?\n/);
	const problems = [];
	let okCount = 0;
	let inFence = false;

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;

		for (const m of line.matchAll(wikiRe)) {
			const [raw, , inner] = m;
			const { target } = parseWikiTarget(inner);
			if (!target) continue;
			// Image embeds are not links to posts.
			if (IMAGE_EXT.test(target)) continue;

			totalLinks += 1;
			const { post: hit } = resolveTarget(index, target, null);
			if (hit) {
				okCount += 1;
				inbound.set(
					hit.slug.toLowerCase(),
					(inbound.get(hit.slug.toLowerCase()) ?? 0) + 1,
				);
			} else {
				broken += 1;
				problems.push({ line: i + 1, raw, target, alias, anchor });
			}
		}
	}

	if (problems.length === 0) {
		if (okCount > 0) console.log(`  ✔ ${post.slug}  （${okCount} 条内链正常）`);
	} else {
		console.log(
			`  ✘ ${post.slug}  （${okCount} 条正常，${problems.length} 条死链）`,
		);
		for (const p of problems) {
			console.log(`      第 ${p.line} 行  ${p.raw}`);
			// Prefer an exact normalized match before suggesting a nearby slug by edit distance.
			const nk = normalizeKey(p.target);
			const exact = index.posts.find(
				(x) => normalizeKey(x.slug) === nk || normalizeKey(x.title) === nk,
			);
			const near = exact ? null : closestSlug(index.posts, p.target);
			if (exact) {
				console.log(
					`        → 你可能是想指向 ${exact.slug}（${exact.title || exact.slug}）`,
				);
			} else if (near) {
				console.log(
					`        → 是不是写错了？最接近的是 ${near.post.slug}（${near.post.title || near.post.slug}）`,
				);
			} else {
				console.log("        → 目标不存在。可用于内链的 slug：");
				for (const x of index.posts.slice(0, 8)) {
					console.log(`            ${x.slug}  （${x.title || x.slug}）`);
				}
			}
		}
	}
}

console.log(`\n合计 ${totalLinks} 条内链，其中 ${broken} 条死链。`);

if (showOrphans) {
	const orphans = index.posts.filter(
		(p) => (inbound.get(p.slug.toLowerCase()) ?? 0) === 0,
	);
	console.log(`\n没有任何入链的文章（${orphans.length} 篇）：`);
	if (orphans.length === 0) console.log("  （无，网状结构良好）");
	for (const p of orphans) console.log(`  ${p.slug}  （${p.title || p.slug}）`);
	if (orphans.length > 1)
		console.log("提示：给它们互相加一条内链，能改善站内导航与 SEO。");
}

if (broken > 0 && !noStrict) {
	console.log(
		"\n提示：死链不会报错，只会在正文里静默变成纯文本。请把上面的 slug 改成右侧建议值。",
	);
	process.exit(1);
}
process.exit(0);
