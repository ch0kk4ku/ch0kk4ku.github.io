/**
 * Import a Markdown file, such as an Obsidian note, as a blog post.
 *
 * Usage:
 *   pnpm import-post <file-path> [options]
 *
 * Options:
 *   --slug=<slug>          Override the URL slug (normally derived from the filename)
 *   --title=<title>       Override the title (normally the first H1 or the filename)
 *   --date=YYYY-MM-DD     Publication date (defaults to source frontmatter, then today; preserved on update)
 *   --tags=a,b            Comma-separated tags
 *   --category=CTF        Category
 *   --status=<state>      organizing, updating, or none; defaults to the source property
 *   --description=<text>  Summary (defaults to an excerpt of up to 140 characters; preserved on update)
 *   --image=./cover.avif  Cover image
 *   --strip-prefix        Strip a bracketed prefix such as `(submission)` from filename-based titles
 *                         (kept by default; derived slugs always omit the prefix)
 *   --update              Update an existing post while keeping unspecified frontmatter fields
 *   --dry-run             Preview output and changes without writing files
 *
 * Images:
 *   --attachments=<dir>  Attachment directory (defaults to searching upwards for _Images/ and similar directories)
 *   --max-width=1600      Maximum image width
 *   --max-kb=300          Target size limit per image
 *   --no-images          Skip image processing
 *   --allow-missing      Continue if attachments are missing instead of aborting
 *   --keep-names         Keep original image filenames without adding a numeric prefix
 *
 * Wiki links:
 *   --keep-wikilinks           Leave [[note]] links unchanged; otherwise map them to [[slug]] or plain text
 *   --link-map="A=slug,B=slug"  Manually map note names to blog slugs
 *
 * Automatic normalization:
 *   1. Replace the source Obsidian frontmatter with the blog's fields.
 *   2. Add the missing space in `>[!type]` to get `> [!type]`.
 *   3. Remove excess indentation before blockquote markers such as ` > `.
 *   4. Preserve blank lines in blockquotes, including between callouts and their text.
 *   5. Normalize code fence language aliases: payload → sql, console → bash, text/plain → plain.
 *   6. Find and compress `![[image.png]]` embeds, save them under public/assets/images/posts/<slug>/,
 *      and rewrite the references.
 *   7. Report mapped links and links converted to plain text.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import sharp from "sharp";
import {
	buildPostsIndex,
	findPostByContent,
	findPostByTitle,
	resolveTarget,
} from "./lib/posts-index.js";
import { slugifyPath, slugifySegment } from "./lib/slug.js";

const REPO_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

/** Read the site's timezone from siteConfig.ts without requiring tsx. */
function readSiteTimezone() {
	try {
		const text = fs.readFileSync(
			path.join(REPO_ROOT, "src/config/siteConfig.ts"),
			"utf8",
		);
		const m = text.match(/^\s*timezone:\s*"([^"]+)"/m);
		return m?.[1] || "Asia/Shanghai";
	} catch {
		return "Asia/Shanghai";
	}
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const flags = new Map();
const positional = [];

/**
 * Boolean flags never consume the next argument.
 * This keeps the path in `--update "path.md"` available as a positional argument.
 */
const BOOLEAN_FLAGS = new Set([
	"update",
	"dry-run",
	"no-images",
	"no-lqip",
	"allow-missing",
	"keep-wikilinks",
	"strip-prefix",
	"keep-names",
]);

for (let i = 0; i < argv.length; i += 1) {
	const arg = argv[i];
	if (arg.startsWith("--")) {
		const [key, ...rest] = arg.slice(2).split("=");
		if (rest.length > 0) {
			flags.set(key, rest.join("="));
			continue;
		}
		if (BOOLEAN_FLAGS.has(key)) {
			flags.set(key, "");
			continue;
		}
		// Value-taking options consume the next argument only if it does not start with --.
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith("--")) {
			flags.set(key, next);
			i += 1;
		} else {
			flags.set(key, "");
		}
	} else {
		positional.push(arg);
	}
}

const dryRun = flags.has("dry-run");
const sourcePath = positional[0];

if (!sourcePath) {
	console.error(
		"用法: pnpm import-post <文件路径> [--slug=... --title=... --date=... --tags=a,b --category=... --dry-run]",
	);
	process.exit(1);
}
if (!fs.existsSync(sourcePath)) {
	console.error(`找不到文件：${sourcePath}`);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// Read and normalize the source
// ---------------------------------------------------------------------------

const raw = fs.readFileSync(sourcePath, "utf8").replace(/^\uFEFF/, "");
const modifications = [];

/** Separate the frontmatter, if present, from the body. */
function splitFrontmatter(text) {
	const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!match) return { front: "", body: text };
	return { front: match[1], body: text.slice(match[0].length) };
}

const { front: sourceFront, body: sourceBody } = splitFrontmatter(raw);
if (sourceFront) modifications.push("丢弃源文件的 Obsidian frontmatter");

let postStatus;
try {
	postStatus = flags.has("status")
		? flags.get("status")
		: /^status[ \t]*:/m.test(sourceFront)
			? matter(`---\n${sourceFront}\n---\n`).data.status
			: undefined;
} catch (error) {
	console.error(`无法读取笔记中的 status：${error.message}`);
	process.exit(1);
}
if (postStatus !== undefined && !["organizing", "updating", "none"].includes(postStatus)) {
	console.error("无效的文章状态：status 只能是 organizing、updating 或 none。");
	process.exit(1);
}

/** Identify lines inside fenced code blocks so normalization can skip them. */
function fencedLineIndexes(lines) {
	const inside = new Array(lines.length).fill(false);
	let open = false;
	let marker = "";
	for (let i = 0; i < lines.length; i += 1) {
		const m = lines[i].match(/^\s*(`{3,}|~{3,})/);
		if (!open && m) {
			open = true;
			marker = m[1];
			inside[i] = true;
			continue;
		}
		if (open) {
			inside[i] = true;
			if (m && m[1][0] === marker[0] && m[1].length >= marker.length)
				open = false;
		}
	}
	return inside;
}

const LANG_ALIASES = new Map([
	["payload", "sql"],
	["console", "bash"],
	["text", "plain"],
	["plaintext", "plain"],
	["text/plain", "plain"],
]);

function normalizeBody(text) {
	const lines = text.split("\n");
	const inFence = fencedLineIndexes(lines);
	const out = [];
	let fixedCalloutSpace = 0;
	let fixedIndentedQuote = 0;
	const fixedLangs = new Set();

	for (let i = 0; i < lines.length; i += 1) {
		let line = lines[i];

		if (!inFence[i]) {
			// 2. Add a missing space after the blockquote marker: ">[!warning] ..." -> "> [!warning] ...".
			if (/^\s{0,3}>\s*\[!/.test(line) && !/^>\s\[!/.test(line)) {
				line = line.replace(/^(\s{0,3})>\s*(\[!)/, "$1> $2");
				fixedCalloutSpace += 1;
			}
			// 3. Remove excess blockquote indentation: " > xxx" -> "> xxx".
			else if (
				/^\s+>\s?/.test(line) &&
				!/^\s*>/.test(line.replace(/^\s+/, ">"))
			) {
				const stripped = line.replace(/^\s+>\s?/, "> ");
				if (stripped !== line) {
					line = stripped;
					fixedIndentedQuote += 1;
				}
			} else if (/^\s{1,3}>\s/.test(line) && !/^>/.test(line)) {
				const stripped = line.replace(/^\s+>\s?/, "> ");
				if (stripped !== line) {
					line = stripped;
					fixedIndentedQuote += 1;
				}
			}
		}

		// 5. Normalize fenced code language aliases.
		if (inFence[i]) {
			const m = line.match(/^(\s*)(`{3,}|~{3,})([A-Za-z0-9_+./-]+)\s*$/);
			if (m && LANG_ALIASES.has(m[3].toLowerCase())) {
				fixedLangs.add(`${m[3]}→${LANG_ALIASES.get(m[3].toLowerCase())}`);
				line = `${m[1]}${m[2]}${LANG_ALIASES.get(m[3].toLowerCase())}`;
			}
		}

		out.push(line);
	}

	// 4. Preserve blank lines inside blockquotes, including after callout markers,
	//    to keep the layout of the source note.
	const compacted = out;

	if (fixedCalloutSpace > 0)
		modifications.push(`补全 callout 标记空格：${fixedCalloutSpace} 处`);
	if (fixedIndentedQuote > 0)
		modifications.push(`修正多余缩进的引用行：${fixedIndentedQuote} 处`);
	if (fixedLangs.size > 0)
		modifications.push(`代码块语言归一化：${[...fixedLangs].join(", ")}`);

	// Identify fenced code lines in the normalized body before adjusting headings.
	const finalFence = fencedLineIndexes(compacted);
	const { lines: leveled, shifted } = normalizeHeadingLevels(
		compacted,
		finalFence,
	);
	if (shifted > 0)
		modifications.push(
			`标题层级归位：全部提升 ${shifted} 级（最浅标题统一为 h2）`,
		);

	return leveled.join("\n");
}

/**
 * Promote top-level body headings to H2 when they start deeper (the post title is H1).
 * Notes often start at H3, which would otherwise leave a gap in the table of contents.
 */
function normalizeHeadingLevels(lines, inFence) {
	let minLevel = Number.POSITIVE_INFINITY;
	for (let i = 0; i < lines.length; i += 1) {
		if (inFence[i]) continue;
		const m = lines[i].match(/^(#{1,6})\s+\S/);
		if (m) minLevel = Math.min(minLevel, m[1].length);
	}
	if (!Number.isFinite(minLevel) || minLevel <= 2) return { lines, shifted: 0 };

	const delta = minLevel - 2;
	const next = lines.map((line, i) => {
		if (inFence[i]) return line;
		const m = line.match(/^(#{1,6})(\s+\S.*)$/);
		if (!m) return line;
		const level = Math.max(2, m[1].length - delta);
		return `${"#".repeat(level)}${m[2]}`;
	});
	return { lines: next, shifted: delta };
}

// ---------------------------------------------------------------------------
// Obsidian images and wiki links
// ---------------------------------------------------------------------------

const IMAGE_EXTS = new Set([
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"avif",
	"bmp",
	"svg",
]);
const POST_IMAGE_DIR = "public/assets/images/posts";

/** Search upwards from the note for an attachment directory such as _Images/ at the vault root. */
function findAttachmentsDir(notePath, override) {
	if (override) return path.resolve(override);
	const noteDir = path.dirname(path.resolve(notePath));
	const names = ["_Images", "_images", "images", "attachments", "Assets"];
	let dir = noteDir;
	for (let depth = 0; depth < 8; depth += 1) {
		for (const name of names) {
			const candidate = path.join(dir, name);
			if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
				return candidate;
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return noteDir; // Fall back to the note's own directory.
}

/** Prefer compact lossless output; fall back to narrower, lossy output if needed. */
async function compressScreenshot(file, { maxWidth, maxKb }) {
	const buf = fs.readFileSync(file);
	const meta = await sharp(buf).metadata();
	const srcW = meta.width ?? 0;
	const srcH = meta.height ?? 0;
	const ext = path.extname(file).slice(1).toLowerCase();

	// Preserve SVG and animated images to avoid losing vector data or animation.
	if (ext === "svg" || (meta.pages ?? 1) > 1) {
		return {
			buffer: buf,
			ext,
			srcW,
			srcH,
			outW: srcW,
			outH: srcH,
			srcBytes: buf.length,
			mode: "原样（SVG/动图）",
		};
	}

	const scaleTo = (width) => {
		let pipeline = sharp(buf).rotate();
		if (srcW > width) pipeline = pipeline.resize({ width });
		return pipeline;
	};

	const tryLossless = async (width) => {
		const webp = await scaleTo(width)
			.webp({ lossless: true, effort: 6 })
			.toBuffer();
		const png = await scaleTo(width)
			.png({ compressionLevel: 9, palette: true, quality: 90 })
			.toBuffer();
		// Consider retaining the original when its width is already within the limit.
		// Some PNG screenshots are already optimized and grow when re-encoded.
		const candidates = [
			{ buffer: webp, ext: "webp", mode: "无损 WebP" },
			{ buffer: png, ext: "png", mode: "PNG 调色板" },
		];
		// Regular PNG preserves colors and can be smaller than indexed PNG for some screenshots.
		if (ext === "png") {
			const plainPng = await scaleTo(width)
				.png({ compressionLevel: 9 })
				.toBuffer();
			candidates.push({ buffer: plainPng, ext: "png", mode: "PNG 常规压缩" });
		}
		if (srcW > 0 && srcW <= width) {
			candidates.push({ buffer: buf, ext, mode: "保持原图（已足够紧凑）" });
		}
		candidates.sort((a, b) => a.buffer.length - b.buffer.length);
		// Keep the original if every re-encoded candidate is larger.
		if (candidates[0].buffer.length > buf.length) {
			return { buffer: buf, ext, mode: "保持原图（重编码反而更大）" };
		}
		return candidates[0];
	};

	let width = srcW > 0 ? Math.min(srcW, maxWidth) : maxWidth;
	let picked = await tryLossless(width);
	let mode = picked.mode;

	const limitBytes = maxKb * 1024;
	if (picked.buffer.length > limitBytes) {
		// Cap the width at 1280 px and lower the quality in steps.
		const fallbackWidth = Math.min(width, 1280);
		for (const quality of [92, 85, 78]) {
			const out = await scaleTo(fallbackWidth)
				.webp({ quality, effort: 6 })
				.toBuffer();
			picked = { buffer: out, ext: "webp" };
			width = fallbackWidth;
			mode = `有损 q${quality}`;
			if (out.length <= limitBytes) break;
			if (quality === 78) mode = "有损 q78（仍超标）";
		}
	}

	const outMeta = await sharp(picked.buffer).metadata();
	return {
		buffer: picked.buffer,
		ext: picked.ext,
		srcW,
		srcH,
		outW: outMeta.width ?? srcW,
		outH: outMeta.height ?? srcH,
		srcBytes: buf.length,
		mode,
	};
}

const escapeAttr = (value) =>
	String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/**
 * Compress and copy embedded images, then rewrite them to site-relative paths:
 *   ![[a.png]] / ![[a.png|300]]  Obsidian image embeds
 *   ![](relative-path.png)       Standard Markdown image embeds
 */
async function processImages(body, ctx) {
	const { slug, notePath, attachmentsDir, maxWidth, maxKb, dryRun } = ctx;
	const report = [];
	const missing = [];
	const resolved = new Map();
	const outDirAbs = path.resolve(POST_IMAGE_DIR, slug);
	let index = 0;

	const handle = async (name) => {
		const key = name.trim();
		if (!key) return null;
		if (resolved.has(key)) return resolved.get(key);

		const candidates = [
			path.join(attachmentsDir, key),
			path.join(path.dirname(path.resolve(notePath)), key),
		];
		const abs = candidates.find((p) => fs.existsSync(p));
		if (!abs) {
			missing.push(key);
			return null;
		}

		index += 1;
		const base = path.basename(key, path.extname(key));
		const safe = slugifySegment(base).slice(0, 40) || `image-${index}`;
		const info = await compressScreenshot(abs, { maxWidth, maxKb });
		const fileName = `${String(index).padStart(2, "0")}-${safe}.${info.ext}`;
		const webPath = `/${POST_IMAGE_DIR.replace(/^public\//, "")}/${slug}/${fileName}`;

		if (!dryRun) {
			fs.mkdirSync(outDirAbs, { recursive: true });
			fs.writeFileSync(path.join(outDirAbs, fileName), info.buffer);
		}
		report.push({ source: path.basename(abs), fileName, webPath, ...info });
		resolved.set(key, webPath);
		return webPath;
	};

	let out = body;

	// 1) Obsidian image embeds.
	const embedRe = /!\[\[([^\]|\n]+?)(?:\|([^\]]*))?\]\]/g;
	for (const match of [...body.matchAll(embedRe)]) {
		const [raw, rawName, size] = match;
		const name = rawName.trim();
		const ext = path.extname(name).slice(1).toLowerCase();
		if (!IMAGE_EXTS.has(ext)) continue; // Let wiki link handling handle note embeds.
		const webPath = await handle(name);
		if (!webPath) continue; // Leave missing embeds unchanged and report them later.
		const alt = path.basename(name, path.extname(name));
		const replacement = size?.trim()
			? `<img src="${webPath}" width="${escapeAttr(size.trim())}" alt="${escapeAttr(alt)}">`
			: `![${alt}](${webPath})`;
		out = out.split(raw).join(replacement);
	}

	// 2) Local image embeds in standard Markdown.
	const mdRe = /!\[([^\]]*)\]\((?!https?:|data:|\/)([^)]+)\)/g;
	for (const match of [...out.matchAll(mdRe)]) {
		const [raw, alt, rel] = match;
		let decoded = rel.trim();
		try {
			decoded = decodeURIComponent(decoded);
		} catch {
			/* Keep the undecoded path. */
		}
		const abs = path.resolve(path.dirname(path.resolve(notePath)), decoded);
		if (!fs.existsSync(abs)) {
			missing.push(decoded);
			continue;
		}
		const webPath = await handle(path.basename(abs));
		if (!webPath) continue;
		out = out
			.split(raw)
			.join(`![${alt || path.basename(decoded)}](${webPath})`);
	}

	return { body: out, report, missing };
}

/**
 * Rewrite wiki links to [[slug]] when the target matches an existing post by slug,
 * title, or --link-map. Otherwise render the link as plain text.
 *
 * `[[note]]`          → `[[slug]]` on a match, otherwise `note`
 * `[[note|label]]`    → `[[slug|label]]` on a match, otherwise `label`
 * `[[note#section]]`  → `[[slug#section]]` on a match, otherwise `note › section`
 */
function stripWikiLinks(text, resolveToSlug) {
	const stripped = [];
	const mapped = [];
	let inFence = false;

	// Track fenced code blocks line by line and leave example links inside them unchanged.
	const out = text
		.split(/\r?\n/)
		.map((line) => {
			if (/^\s*(```|~~~)/.test(line)) {
				inFence = !inFence;
				return line;
			}
			if (inFence) return line;

			return line.replace(/(!?)\[\[([^\]\n]+?)\]\]/g, (raw, _bang, inner) => {
				const parts = inner.split("|");
				const targetWithAnchor = parts[0].trim();
				const display = parts.slice(1).join("|").trim();
				const [target, ...anchorParts] = targetWithAnchor.split("#");
				const anchor = anchorParts.join("#").trim();
				const ext = path.extname(target).slice(1).toLowerCase();
				if (IMAGE_EXTS.has(ext)) return raw; // Image embeds are handled separately.

				// Try mapping to an existing post first.
				if (resolveToSlug) {
					const slug = resolveToSlug(target.trim());
					if (slug) {
						const linkTarget = anchor ? `${slug}#${anchor}` : slug;
						const rendered = display
							? `[[${linkTarget}|${display}]]`
							: `[[${linkTarget}]]`;
						mapped.push({ raw, rendered, slug });
						return rendered;
					}
				}

				const plain = display || (anchor ? `${target} › ${anchor}` : target);
				stripped.push({ raw, plain });
				return plain;
			});
		})
		.join("\n");

	return { text: out, stripped, mapped };
}

/** Parse --link-map="Obsidian note name=blog-slug,...". */
function parseLinkMap(raw) {
	const map = new Map();
	if (!raw) return map;
	for (const pair of String(raw).split(/[,;]/)) {
		const index = pair.lastIndexOf("=");
		if (index <= 0) continue;
		map.set(
			pair.slice(0, index).trim().toLowerCase(),
			pair.slice(index + 1).trim(),
		);
	}
	return map;
}

let normalizedBody = normalizeBody(sourceBody).replace(/^\s*\n/, "");

// ---------------------------------------------------------------------------
// Derive metadata
// ---------------------------------------------------------------------------

/** Common writeup headings that should not supply a post title or description. */
const STRUCTURAL_HEADINGS = new Set([
	"abstract",
	"summary",
	"web",
	"misc",
	"pwn",
	"reverse",
	"re",
	"crypto",
	"blockchain",
	"ai",
	"iot",
	"mobile",
	"forensics",
	"osint",
	"附录",
	"附录与脚本",
	"appendix",
]);

function firstHeading(text) {
	// Use only H1 (`# Title`) for a post title; deeper headings are usually section names.
	// If an Obsidian note has no H1, use the filename instead.
	// Remove fenced code first so comments such as Python's `# -*- coding -*-`
	// are not mistaken for H1 headings.
	const withoutCode = text
		.replace(/```[\s\S]*?```/g, "")
		.replace(/~~~[\s\S]*?~~~/g, "");
	for (const line of withoutCode.split("\n")) {
		const m = line.match(/^#\s+(.+)$/);
		if (m && !STRUCTURAL_HEADINGS.has(m[1].trim().toLowerCase()))
			return m[1].trim();
	}
	return "";
}

/** Strip a leading bracketed label, such as `(submission)` or `(final)`, from a filename. */
function stripBracketPrefix(name) {
	return name.replace(/^[（(【[]\s*[^）)】\]]{1,12}\s*[）)】\]]\s*/, "").trim();
}

function stripMarkdown(text) {
	return text
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/`[^`]*`/g, " ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^>\s?/gm, " ")
		.replace(/[#*_>~$|]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function deriveDescription(text) {
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (
			!line ||
			/^#{1,6}\s/.test(line) ||
			line.startsWith("```") ||
			line.startsWith(">")
		)
			continue;
		// Skip structural headings such as a line containing only "web" or "misc".
		if (STRUCTURAL_HEADINGS.has(line.toLowerCase())) continue;
		const clean = stripMarkdown(line);
		if (clean.length >= 12) return clean.slice(0, 140);
	}
	return stripMarkdown(text).slice(0, 140);
}

const baseName = path.basename(sourcePath).replace(/\.(md|mdx)$/i, "");
// Keep bracketed prefixes in filename-based titles unless --strip-prefix is set.
// Derived slugs always omit the prefix so labels such as ti-jiao-ban stay out of URLs.
const cleanName = stripBracketPrefix(baseName) || baseName;
const titleSource = flags.has("strip-prefix") ? cleanName : baseName;
const title = flags.get("title") || firstHeading(normalizedBody) || titleSource;
let slug = flags.get("slug") || slugifyPath(cleanName);

const updateMode = flags.has("update");
const postFileFor = (s) => path.join("src/content/posts", `${s}.md`);
const postExists = (s) => fs.existsSync(path.resolve(postFileFor(s)));

// ---------------------------------------------------------------------------
// Rename detection: a new note filename can produce a new slug for the same post.
//
// Obsidian derives note titles from filenames. Reimporting a renamed note without
// checking for the original post could create a duplicate and leave the old URL stale.
//
// Match by title first, allowing changes in case and punctuation. If that fails,
// compare body content; in testing, a renamed copy scored 100% and other posts scored below 5%.
// Keep the existing filename and URL, updating the title and body in place.
// ---------------------------------------------------------------------------

let renamed = null;
if (!flags.has("slug") && !postExists(slug)) {
	const index = buildPostsIndex();

	const byTitle = findPostByTitle(index, title);
	if (byTitle && byTitle.slug !== slug) {
		renamed = {
			oldSlug: byTitle.slug,
			oldTitle: byTitle.title,
			oldFile: byTitle.rel,
			newSlug: slug,
			via: "标题相同",
		};
	} else {
		const byContent = findPostByContent(index, normalizedBody);
		if (byContent && byContent.post.slug !== slug) {
			renamed = {
				oldSlug: byContent.post.slug,
				oldTitle: byContent.post.title,
				oldFile: byContent.post.rel,
				newSlug: slug,
				via: `正文重合 ${(byContent.score * 100).toFixed(0)}%`,
			};
		}
	}

	if (renamed) slug = renamed.oldSlug; // Preserve the existing URL.
}

if (renamed && !updateMode) {
	console.error(
		[
			"",
			"这篇笔记看起来是已有文章的「改名」：",
			`  已有文章：${renamed.oldFile}（标题「${renamed.oldTitle}」）`,
			`  判定依据：${renamed.via}`,
			`  旧网址  ：/posts/${renamed.oldSlug}/`,
			`  新文件名派生出的网址：/posts/${renamed.newSlug}/`,
			"",
			"为了不让旧链接失效，默认保持旧网址、只更新标题与正文。请加 --update 执行：",
			`  pnpm update-post "${sourcePath}"`,
			"",
			"如果你确实想让它变成一篇独立的新文章（新网址），请显式指定 slug：",
			`  pnpm import-post "${sourcePath}" --slug=${renamed.newSlug}`,
			"",
		].join("\n"),
	);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// Process images and wiki links before deriving the description so raw markup stays out of it.
// ---------------------------------------------------------------------------

const attachmentsDir = findAttachmentsDir(
	sourcePath,
	flags.get("attachments") || "",
);
const maxWidth = Number(flags.get("max-width")) || 1600;
const maxKb = Number(flags.get("max-kb")) || 300;

let imageReport = { report: [], missing: [] };
if (!flags.has("no-images")) {
	imageReport = await processImages(normalizedBody, {
		slug,
		notePath: sourcePath,
		attachmentsDir,
		maxWidth,
		maxKb,
		dryRun,
	});
	normalizedBody = imageReport.body;
}

// Rewrite links to existing posts as [[slug]]; fall back to plain text only when unmatched.
const linkMap = parseLinkMap(flags.get("link-map"));
const postsIndex = buildPostsIndex();
const resolveToSlug = (target) => {
	const { post } = resolveTarget(postsIndex, target, linkMap);
	return post?.slug ?? null;
};

const wiki = flags.has("keep-wikilinks")
	? { text: normalizedBody, stripped: [], mapped: [] }
	: stripWikiLinks(normalizedBody, resolveToSlug);
normalizedBody = wiki.text;

// Warn separately about embeds left by --no-images, since the blog cannot render Obsidian image syntax.
const leftoverEmbeds = [...normalizedBody.matchAll(/!\[\[[^\]\n]+\]\]/g)]
	.map((m) => m[0])
	.filter((raw) => {
		const name = raw.slice(3, -2).split("|")[0].trim();
		return IMAGE_EXTS.has(path.extname(name).slice(1).toLowerCase());
	});
const sourceDate = sourceFront.match(
	/^(?:date|created):\s*([0-9]{4}-[0-9]{2}-[0-9]{2})/m,
)?.[1];
const today = new Intl.DateTimeFormat("en-CA", {
	timeZone: readSiteTimezone(),
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
}).format(new Date());

// ---------------------------------------------------------------------------
// Update mode preserves existing frontmatter unless a field is explicitly changed.
// ---------------------------------------------------------------------------

const targetRel = path.join("src/content/posts", `${slug}.md`);
const targetPath = path.resolve(targetRel);
const targetExists = fs.existsSync(targetPath);

let existingFrontRaw = "";
if (targetExists) {
	const existingText = fs
		.readFileSync(targetPath, "utf8")
		.replace(/^\uFEFF/, "");
	const m = existingText.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	existingFrontRaw = m ? m[1].replace(/^\uFEFF/, "") : "";
}
const existingField = (key) => {
	const raw = existingFrontRaw.match(new RegExp(`^${key}:\\s*(.*)$`, "m"))?.[1];
	if (raw === undefined) return undefined;
	return raw.trim().replace(/^["']|["']$/g, "");
};
const existingTags = (() => {
	const inline = existingFrontRaw.match(/^tags:\s*\[(.*?)\]/m)?.[1];
	if (inline !== undefined) {
		return inline
			.split(",")
			.map((t) => t.trim().replace(/^["']|["']$/g, ""))
			.filter(Boolean);
	}
	return [];
})();

// In update mode, fall back to existing values when options are not supplied.
const keep = updateMode && targetExists;
const published =
	flags.get("date") ||
	(keep ? existingField("published") : "") ||
	sourceDate ||
	today;
const tags = flags.has("tags")
	? (flags.get("tags") || "")
			.split(/[,，]/)
			.map((t) => t.trim())
			.filter(Boolean)
	: keep
		? existingTags
		: [];
const category = flags.has("category")
	? flags.get("category") || ""
	: keep
		? (existingField("category") ?? "")
		: "";
const description =
	flags.get("description") ||
	(keep ? existingField("description") : "") ||
	deriveDescription(normalizedBody);
const image = flags.get("image") || (keep ? existingField("image") : "") || "";

const yamlString = (value) =>
	`"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** Replace selected frontmatter fields while retaining others such as series and license. */
function patchFrontmatter(raw, updates) {
	const lines = raw.split("\n");
	const seen = new Set();
	const out = [];
	for (const line of lines) {
		const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
		if (m && Object.hasOwn(updates, m[1])) {
			out.push(`${m[1]}: ${updates[m[1]]}`);
			seen.add(m[1]);
		} else {
			out.push(line);
		}
	}
	for (const [key, value] of Object.entries(updates)) {
		if (!seen.has(key)) out.push(`${key}: ${value}`);
	}
	return out.join("\n");
}

let frontmatter;
if (keep) {
	// Update the status only when it was explicitly provided.
	// Preserve other fields, including draft, pinned, series, and license.
	const updates = {
		title: yamlString(title),
		published,
		description: yamlString(description),
		image: image ? yamlString(image) : '""',
		tags: `[${tags.map((t) => yamlString(t)).join(", ")}]`,
		category: category ? yamlString(category) : '""',
		...(postStatus !== undefined ? { status: postStatus } : {}),
	};
	frontmatter = `---\n${patchFrontmatter(existingFrontRaw, updates)}\n---\n`;
} else {
	frontmatter = [
		"---",
		`title: ${yamlString(title)}`,
		`published: ${published}`,
		`description: ${yamlString(description)}`,
		`image: ${image ? yamlString(image) : '""'}`,
		`tags: [${tags.map((t) => yamlString(t)).join(", ")}]`,
		`category: ${category ? yamlString(category) : '""'}`,
		...(postStatus !== undefined ? [`status: ${postStatus}`] : []),
		"draft: false",
		"---",
		"",
	].join("\n");
}

const finalContent = `${frontmatter}${normalizedBody.trimEnd()}\n`;

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

console.log(`源文件  : ${sourcePath}`);
console.log(`标题    : ${title}`);
console.log(`slug    : ${slug}`);
console.log(`发布日期: ${published}`);
console.log(`标签    : ${tags.join(", ") || "（无）"}`);
console.log(`分类    : ${category || "（无）"}`);
console.log(`简介    : ${description}`);
console.log(`目标    : ${targetRel}`);
if (renamed) {
	console.log(
		`改名识别: 原为 ${renamed.oldFile}（标题「${renamed.oldTitle}」），将保持旧网址 /posts/${slug}/`,
	);
}
console.log(`正文字数: ${normalizedBody.length} 字符`);
console.log("\n所做的规范化：");
if (modifications.length === 0) console.log("  （无需修改）");
for (const m of modifications) console.log(`  - ${m}`);

// ---------------------------------------------------------------------------
// Image and wiki link report
// ---------------------------------------------------------------------------

if (!flags.has("no-images")) {
	console.log(`\n附件目录：${attachmentsDir}`);
	if (imageReport.report.length === 0) {
		console.log("图片    ：（正文里没有图片）");
	} else {
		console.log(`图片    ：共 ${imageReport.report.length} 张`);
		for (const r of imageReport.report) {
			console.log(
				`  ${r.fileName}  ${r.srcW}×${r.srcH} ${(r.srcBytes / 1024).toFixed(0)} KB → ${r.outW}×${r.outH} ${(r.buffer.length / 1024).toFixed(0)} KB（${r.mode}）`,
			);
		}
	}
}

if (wiki.mapped.length > 0) {
	console.log(`\n内链已关联到已有文章（${wiki.mapped.length} 处）：`);
	for (const m of wiki.mapped) {
		console.log(`  ${m.raw} → ${m.rendered}`);
	}
}

if (wiki.stripped.length > 0) {
	console.log(`\n内链转为纯文本（${wiki.stripped.length} 处）：`);
	for (const s of wiki.stripped) console.log(`  ${s.raw} → ${s.plain}`);
	if (postsIndex.posts.length > 0) {
		console.log("  可用目标：");
		for (const p of postsIndex.posts.slice(0, 10)) {
			console.log(`    ${p.slug}  （${p.title || p.slug}）`);
		}
		console.log(
			'  如果笔记名和 slug 差别较大，可用 --link-map="笔记名=slug,..." 指定。',
		);
	}
}

if (imageReport.missing.length > 0) {
	console.log(`\n⚠ 找不到的附件（${imageReport.missing.length} 个）：`);
	for (const m of imageReport.missing) console.log(`  ${m}`);
}

if (leftoverEmbeds.length > 0) {
	console.log(
		`\n⚠ 仍有 ${leftoverEmbeds.length} 处 Obsidian 图片语法未被处理（--no-images）：`,
	);
	for (const raw of leftoverEmbeds) console.log(`  ${raw}`);
}

if (imageReport.missing.length > 0 && !flags.has("allow-missing")) {
	console.error(
		"\n存在找不到的附件，已中止（避免发出去一堆裂图）。确认无误可加 --allow-missing 强制导入。",
	);
	process.exit(1);
}

if (targetExists && !updateMode) {
	console.error(
		`\n目标文件已存在，未覆盖：${targetRel}\n如需按这篇笔记更新它，请加 --update。`,
	);
	process.exit(1);
}

if (updateMode && !targetExists) {
	console.log(`\n提示：目标不存在（${targetRel}），将按新建处理。`);
}

if (dryRun) {
	console.log(
		`\n[dry-run] 未写入任何文件${updateMode && targetExists ? "（更新模式）" : ""}。生成的前 40 行预览：`,
	);
	console.log(finalContent.split("\n").slice(0, 40).join("\n"));
	process.exit(0);
}

fs.mkdirSync(path.dirname(targetPath), { recursive: true });
fs.writeFileSync(targetPath, finalContent);
console.log(`\n已${updateMode && targetExists ? "更新" : "写入"} ${targetRel}`);

// Remove old images that are no longer referenced when updating a post.
if (updateMode && targetExists && imageReport.report.length >= 0) {
	const imageDir = path.resolve(POST_IMAGE_DIR, slug);
	if (fs.existsSync(imageDir)) {
		const keepFiles = new Set(imageReport.report.map((r) => r.fileName));
		const stale = fs.readdirSync(imageDir).filter((f) => !keepFiles.has(f));
		if (stale.length > 0) {
			for (const f of stale) fs.rmSync(path.join(imageDir, f), { force: true });
			console.log(`清理旧图片 ${stale.length} 个：${stale.join(", ")}`);
		}
	}
}
console.log("本地 `pnpm dev` 预览，确认无误后 git push 即上线。");
