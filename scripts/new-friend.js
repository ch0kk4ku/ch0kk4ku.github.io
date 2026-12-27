/**
 * Interactive blogroll maintenance tool.
 *
 * Usage:
 *   pnpm friend            Add a blogroll entry interactively
 *   pnpm friend:list       List all current entries
 *   pnpm friend:edit       Edit an entry interactively (press Enter to keep a value)
 *   pnpm friend:remove     Remove an entry interactively
 *
 * Options can edit only the specified fields without prompting:
 *   pnpm friend:edit --index=2 --title="New name" --url="https://new.example"
 *   pnpm friend:edit --index=2 --img="D:\pics\new.png"   # Replace, crop, and self-host the avatar
 *   pnpm friend:edit --index=2 --remove-image            # Clear the avatar
 *   pnpm friend:edit --index=2 --disable                 # Disable the entry and hide its card
 *
 * The script writes entries to the friendsConfig array in src/config/friendsConfig.ts.
 * It leaves the rest of the file alone and requires no hand-written TypeScript objects.
 *
 * Avatars are self-hosted and center-cropped to a square by default.
 *   Accepted inputs: local image file, remote URL, or site-relative path starting with `/`.
 *   Image hosts such as CNBlogs, Weibo, and Bilibili may return 403 for hotlinked images.
 *   The script downloads remote images and crops them like local files:
 *
 *     pnpm friend --title="Friend's blog" --url="https://friend.com" --img="https://friend.com/a.png"
 *     pnpm friend --title="Friend's blog" --url="https://friend.com" --img="D:\pics\avatar.jpg"
 *       Both save to public/friends/ and write a /friends/ path to the config.
 *
 *   Options:
 *     --no-crop      Keep the original aspect ratio
 *     --embed        Embed small images (up to 256 KB) as data URIs in the config
 *     --no-download  Keep the original remote URL without processing the image
 */
import fs from "node:fs";
import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { slugifySegment } from "./lib/slug.js";

// Override the configuration path to test with a temporary copy instead of the real config.
const CONFIG_PATH = process.env.FRIEND_CONFIG_PATH
	? path.resolve(process.env.FRIEND_CONFIG_PATH)
	: path.resolve("src/config/friendsConfig.ts");
const REPO_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const ARRAY_START = "export const friendsConfig: FriendLink[] = [";

// ---------------------------------------------------------------------------
// Read and parse the config
// ---------------------------------------------------------------------------

function readConfig() {
	if (!fs.existsSync(CONFIG_PATH)) {
		console.error(`找不到配置文件：${CONFIG_PATH}`);
		process.exit(1);
	}
	return fs.readFileSync(CONFIG_PATH, "utf8");
}

/** Find the bounds [start, end) of the friendsConfig array contents. */
function arrayBounds(text) {
	const start = text.indexOf(ARRAY_START);
	if (start === -1) {
		console.error("在 friendsConfig.ts 中找不到 friendsConfig 数组声明。");
		process.exit(1);
	}
	const bodyStart = start + ARRAY_START.length;
	let depth = 1;
	let i = bodyStart;
	let inString = null;
	let inLineComment = false;
	let inBlockComment = false;
	while (i < text.length) {
		const ch = text[i];
		const next = text[i + 1];
		if (inLineComment) {
			if (ch === "\n") inLineComment = false;
		} else if (inBlockComment) {
			if (ch === "*" && next === "/") {
				inBlockComment = false;
				i += 1;
			}
		} else if (inString) {
			if (ch === "\\") i += 1;
			else if (ch === inString) inString = null;
		} else if (ch === '"' || ch === "'" || ch === "`") {
			inString = ch;
		} else if (ch === "/" && next === "/") {
			inLineComment = true;
			i += 1;
		} else if (ch === "/" && next === "*") {
			inBlockComment = true;
			i += 1;
		} else if (ch === "[") {
			depth += 1;
		} else if (ch === "]") {
			depth -= 1;
			if (depth === 0) return { bodyStart, bodyEnd: i };
		}
		i += 1;
	}
	console.error("friendsConfig 数组没有正确闭合。");
	process.exit(1);
}

/** Identify existing blogroll entries by their title field. */
function parseEntries(body) {
	const entries = [];
	const re = /\{\s*title:\s*"((?:[^"\\]|\\.)*)"/g;
	for (const match of body.matchAll(re)) {
		entries.push(match[1]);
	}
	return entries;
}

// ---------------------------------------------------------------------------
// Generate and write entries
// ---------------------------------------------------------------------------

/** Escape text for a double-quoted TypeScript string without shadowing the global `escape` function. */
const escapeForTs = (value) =>
	String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

// ---------------------------------------------------------------------------
// Avatar processing: crop local or remote images and self-host them in public/friends/.
// ---------------------------------------------------------------------------
//
// Accepted inputs (via --img or the interactive prompt):
//   1. Local image files: Windows paths (D:\pic\a.png), relative paths (./a.png or pic/a.png), and file:// URLs.
//   2. Remote URLs: downloaded directly without sending a Referer header.
//   3. Site-relative paths starting with / and data: URIs: kept as supplied.
//
// Processing rules:
//   - By default, center-crop to a square using the shorter side.
//   - --no-crop keeps the original aspect ratio.
//   - --embed stores images up to 256 KB as data URIs; larger images are still self-hosted.
//   - --no-download keeps remote URLs as supplied.
//   - Copy SVG and animated formats (GIF/APNG) without cropping or re-encoding to preserve them.
//   - Flatten alpha for JPEG to prevent colored fringes; keep transparency in other formats.

const FRIENDS_PUBLIC_DIR = path.resolve("public/friends");
const EMBED_SIZE_LIMIT = 256 * 1024; // Do not embed images larger than this.

// Cards show avatars at 64 px; 256 px covers 3x screens with room to spare.
// Lower encoding quality toward the size target so multi-megabyte uploads do not enter the repository.
const AVATAR_MAX_SIDE = 256;
const AVATAR_TARGET_BYTES = 120 * 1024;
const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

const MIME_BY_EXT = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	avif: "image/avif",
	svg: "image/svg+xml",
	ico: "image/x-icon",
	bmp: "image/bmp",
};

const EXT_BY_MIME = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
	"image/avif": "avif",
	"image/svg+xml": "svg",
	"image/x-icon": "ico",
	"image/vnd.microsoft.icon": "ico",
	"image/bmp": "bmp",
};

// Save these formats as supplied rather than re-encoding them with sharp.
const PASSTHROUGH_MIME = new Set(["image/svg+xml", "image/gif"]);

/** Derive a filename under public/friends/ from the site's title. */
function safeFileName(title, ext) {
	const base = slugifySegment(title) || "friend";
	return `${base}.${ext}`;
}

/** Return the absolute path of a local file, or null if it cannot be resolved. */
function resolveLocalFile(value) {
	let candidate = value;
	if (/^file:\/\//i.test(value)) {
		try {
			candidate = fileURLToPath(value);
		} catch {
			return null;
		}
	}
	const attempts = [candidate];
	if (!path.isAbsolute(candidate)) {
		attempts.push(path.resolve(candidate), path.resolve(REPO_ROOT, candidate));
	}
	for (const p of attempts) {
		try {
			if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
		} catch {
			// Ignore permission and similar errors, then try the next path.
		}
	}
	return null;
}

/**
 * Center-crop to a square when requested, preserving the source format where possible.
 * @returns {Promise<{buffer: Buffer, format: string, mime: string, cropped: boolean, note: string}>}
 */
async function toSquareBuffer(input, { crop }) {
	const isBuffer = Buffer.isBuffer(input);
	const meta = await sharp(
		input,
		isBuffer ? {} : { failOn: "none" },
	).metadata();
	const format = (meta.format ?? "png").toLowerCase();
	const width = meta.width ?? 0;
	const height = meta.height ?? 0;
	const pages = meta.pages ?? 1;
	const mime =
		format === "jpg" || format === "jpeg"
			? "image/jpeg"
			: (MIME_BY_EXT[format] ?? "image/png");

	// Keep vector and animated images unchanged.
	if (PASSTHROUGH_MIME.has(mime) || pages > 1) {
		const reason = mime === "image/svg+xml" ? "SVG" : "动图";
		const buffer = isBuffer ? input : fs.readFileSync(input);
		return {
			buffer,
			format,
			mime,
			cropped: false,
			note: `${reason}不裁剪，原样保存（${width}×${height}）`,
		};
	}

	if (!crop || width === 0 || height === 0 || width === height) {
		// Even without cropping, encode the image to limit its dimensions and size.
		const isAlreadySquare = width === height && width > 0;
		const out = await encodeAvatar(input, isBuffer, mime);
		return {
			buffer: out.buffer,
			format: out.format,
			mime: out.mime,
			cropped: false,
			note: isAlreadySquare
				? `已是正方形（${width}×${height}）→ 压缩为 ${out.side}×${out.side}，${(out.buffer.length / 1024).toFixed(1)} KB`
				: `保持原比例（${width}×${height}）→ 压缩到最长边 ${out.side}，${(out.buffer.length / 1024).toFixed(1)} KB`,
		};
	}

	const side = Math.min(width, height);
	const out = await encodeAvatar(input, isBuffer, mime, side);
	return {
		buffer: out.buffer,
		format: out.format,
		mime: out.mime,
		cropped: true,
		note: `已按中间裁剪为 ${out.side}×${out.side}（原 ${width}×${height}），${(out.buffer.length / 1024).toFixed(1)} KB`,
	};
}

/**
 * Cap the longest side at AVATAR_MAX_SIDE and lower quality toward the size target.
 * Blogroll cards show avatars at only 64 px, so there is no need to keep large originals.
 */
async function encodeAvatar(input, isBuffer, mime, cropSide) {
	const limit = cropSide
		? Math.min(cropSide, AVATAR_MAX_SIDE)
		: AVATAR_MAX_SIDE;

	const build = (quality) => {
		let pipeline = sharp(input, isBuffer ? {} : { failOn: "none" }).rotate();
		pipeline = cropSide
			? pipeline.resize(limit, limit, { fit: "cover", position: "centre" })
			: pipeline.resize({
					width: limit,
					height: limit,
					fit: "inside",
					withoutEnlargement: true,
				});

		switch (mime) {
			case "image/jpeg":
				return pipeline
					.flatten({ background: "#ffffff" })
					.jpeg({ quality, mozjpeg: true })
					.toBuffer();
			case "image/webp":
				return pipeline.webp({ quality }).toBuffer();
			case "image/avif":
				return pipeline.avif({ quality }).toBuffer();
			case "image/bmp":
			default:
				return pipeline
					.png({ compressionLevel: 9, palette: true, quality })
					.toBuffer();
		}
	};

	// Start with a format-specific quality and lower it in steps if the image is too large.
	let quality = mime === "image/avif" ? 70 : 84;
	let buffer = await build(quality);
	while (buffer.length > AVATAR_TARGET_BYTES && quality > 48) {
		quality -= 12;
		buffer = await build(quality);
	}

	return {
		buffer,
		format: mime === "image/bmp" ? "png" : (mime.split("/")[1] ?? "png"),
		mime: mime === "image/bmp" ? "image/png" : mime,
		side: limit,
	};
}

/** Save the avatar under public/friends/ and return its site-relative path. */
function saveToPublic(title, prepared) {
	const ext =
		prepared.format === "jpeg" ? "jpg" : (EXT_BY_MIME[prepared.mime] ?? "png");
	const fileName = safeFileName(title, ext);
	fs.mkdirSync(FRIENDS_PUBLIC_DIR, { recursive: true });
	fs.writeFileSync(path.join(FRIENDS_PUBLIC_DIR, fileName), prepared.buffer);
	return {
		fileName,
		webPath: `/friends/${fileName}`,
		bytes: prepared.buffer.length,
	};
}

/**
 * Prepare the avatar value to write to the configuration.
 * - Return empty values, data URIs, and site-relative paths as supplied.
 * - Process local files and save them in public/friends/ or embed them when requested.
 * - Download and process remote images unless --no-download was given.
 * - Report invalid values and leave the field empty.
 */
async function prepareAvatar(rawInput, title) {
	const value = (rawInput ?? "").trim();
	const opts = {
		crop: !flags.has("no-crop"),
		embed: flags.has("embed"),
		noDownload: flags.has("no-download"),
	};

	if (!value) {
		console.log("  头像处理：未填写，卡片将显示首字母占位图");
		return "";
	}
	if (value.startsWith("data:") || value.startsWith("/")) {
		console.log("  头像处理：已是可用的本地形式，原样保留");
		return value;
	}

	// ---- Local file ----
	const localPath = resolveLocalFile(value);
	if (localPath) {
		const original = fs.statSync(localPath).size;
		const prepared = await toSquareBuffer(localPath, opts);
		if (opts.embed && prepared.buffer.length <= EMBED_SIZE_LIMIT) {
			console.log(
				`  头像处理：本地文件 ${path.basename(localPath)}，${prepared.note}，已内嵌为 data URI（${(prepared.buffer.length / 1024).toFixed(1)} KB）`,
			);
			return `data:${prepared.mime};base64,${prepared.buffer.toString("base64")}`;
		}
		const saved = saveToPublic(title, prepared);
		console.log(
			`  头像处理：本地文件 ${path.basename(localPath)}（${(original / 1024).toFixed(1)} KB）→ ${prepared.note}，已拷到 public/friends/${saved.fileName}（${(saved.bytes / 1024).toFixed(1)} KB）`,
		);
		return saved.webPath;
	}

	// ---- Remote URL ----
	if (!/^https?:\/\//i.test(value)) {
		console.log(
			"  头像处理：既不是存在的本地文件，也不是 http(s) URL，已留空（卡片会显示首字母占位图）",
		);
		return "";
	}
	if (opts.noDownload) {
		console.log("  头像处理：--no-download，保留原始远程 URL（不裁剪）");
		return value;
	}

	let res;
	try {
		res = await fetch(value, {
			headers: { "User-Agent": UA, Accept: "image/*,*/*;q=0.8" },
			redirect: "follow",
		});
	} catch (error) {
		console.log(`  头像处理：下载失败（${error.message}），已保留原始 URL`);
		return value;
	}
	if (!res.ok) {
		console.log(
			`  头像处理：下载失败（HTTP ${res.status}${res.status === 403 ? "，防盗链" : ""}），已保留原始 URL`,
		);
		return value;
	}

	const downloaded = Buffer.from(await res.arrayBuffer());
	if (downloaded.length === 0) {
		console.log("  头像处理：下载到 0 字节，已保留原始 URL");
		return value;
	}

	const prepared = await toSquareBuffer(downloaded, opts);
	if (opts.embed) {
		if (prepared.buffer.length <= EMBED_SIZE_LIMIT) {
			console.log(
				`  头像处理：${prepared.note}，已内嵌为 data URI（${(prepared.buffer.length / 1024).toFixed(1)} KB）`,
			);
			return `data:${prepared.mime};base64,${prepared.buffer.toString("base64")}`;
		}
		console.log(
			`  头像处理：裁剪后 ${(prepared.buffer.length / 1024).toFixed(0)} KB 超过 ${EMBED_SIZE_LIMIT / 1024} KB，未内嵌，改为自托管`,
		);
	}

	const saved = saveToPublic(title, prepared);
	console.log(
		`  头像处理：已下载（${(downloaded.length / 1024).toFixed(1)} KB），${prepared.note}，保存为 public/friends/${saved.fileName}（${(saved.bytes / 1024).toFixed(1)} KB）`,
	);
	return saved.webPath;
}

function renderEntry(entry) {
	const tags = entry.tags.map((t) => `"${escapeForTs(t)}"`).join(", ");
	return [
		"\t{",
		`\t\ttitle: "${escapeForTs(entry.title)}",`,
		`\t\timgurl: "${escapeForTs(entry.imgurl)}",`,
		`\t\tdesc: "${escapeForTs(entry.desc)}",`,
		`\t\tsiteurl: "${escapeForTs(entry.siteurl)}",`,
		`\t\ttags: [${tags}],`,
		`\t\tweight: ${entry.weight},`,
		`\t\tenabled: ${entry.enabled === false ? "false" : "true"},`,
		// Only write the shape field when a circular avatar was explicitly selected.
		...(entry.shape === "circle" ? ['\t\tshape: "circle",'] : []),
		"\t},",
	].join("\n");
}

/** Find the text bounds and fields of the entry at index in friendsConfig. */
function entryBlockAt(text, index) {
	const { bodyStart, bodyEnd } = arrayBounds(text);
	const body = text.slice(bodyStart, bodyEnd);
	const blocks = [...body.matchAll(/\n?\t\{[\s\S]*?\n\t\},?/g)];
	if (index < 0 || index >= blocks.length) return null;
	const raw = blocks[index][0];
	const field = (name, fallback = "") =>
		raw.match(new RegExp(`${name}:\\s*"((?:[^"\\\\]|\\\\.)*)"`))?.[1] ??
		fallback;
	const unescapeTs = (v) => v.replace(/\\(.)/g, "$1");
	return {
		raw,
		bodyStart,
		start: bodyStart + blocks[index].index,
		end: bodyStart + blocks[index].index + raw.length,
		entry: {
			title: unescapeTs(field("title")),
			imgurl: unescapeTs(field("imgurl")),
			desc: unescapeTs(field("desc")),
			siteurl: unescapeTs(field("siteurl")),
			tags: (raw.match(/tags:\s*\[([^\]]*)\]/)?.[1] ?? "")
				.split(",")
				.map((t) => unescapeTs(t.trim().replace(/^"|"$/g, "")))
				.filter(Boolean),
			weight: Number.parseInt(raw.match(/weight:\s*(-?\d+)/)?.[1] ?? "10", 10),
			enabled: !/enabled:\s*false/.test(raw),
			// `circle` is fully round; the default is a rounded square.
			shape: /shape:\s*"circle"/.test(raw) ? "circle" : "square",
		},
	};
}

/** Replace the entry at index while preserving its surrounding whitespace. */
function replaceEntryAt(text, index, entry) {
	const found = entryBlockAt(text, index);
	if (!found) return null;
	// Keep the leading newline if the original block has one.
	const prefix = found.raw.startsWith("\n") ? "\n" : "";
	const replacement = prefix + renderEntry(entry).replace(/\n$/, "");
	return text.slice(0, found.start) + replacement + text.slice(found.end);
}

function appendEntry(text, entry) {
	const { bodyStart, bodyEnd } = arrayBounds(text);
	const body = text.slice(bodyStart, bodyEnd);
	const trimmed = body.trim();

	let nextBody;
	if (trimmed === "") {
		nextBody = `\n${renderEntry(entry)}\n`;
	} else {
		const separator = body.trimEnd().endsWith(",") ? "" : ",";
		nextBody = `${body.trimEnd()}${separator}\n${renderEntry(entry)}\n`;
	}
	return text.slice(0, bodyStart) + nextBody + text.slice(bodyEnd);
}

/** Delete the entry at the zero-based index. */
function removeEntry(text, index) {
	const { bodyStart, bodyEnd } = arrayBounds(text);
	const body = text.slice(bodyStart, bodyEnd);
	const re = /\n?\t\{[\s\S]*?\n\t\},?/g;
	const blocks = [...body.matchAll(re)];
	if (index < 0 || index >= blocks.length) return null;
	const target = blocks[index];
	const nextBody =
		body.slice(0, target.index) + body.slice(target.index + target[0].length);
	const cleaned =
		nextBody.trim() === "" ? "\n" : nextBody.replace(/\n{3,}/g, "\n\n");
	return text.slice(0, bodyStart) + cleaned + text.slice(bodyEnd);
}

// ---------------------------------------------------------------------------
// Arguments and prompts
// ---------------------------------------------------------------------------

// Treat the first argument not starting with -- as the subcommand; the rest are options.
const rawArgs = process.argv.slice(2);
const firstPositional = rawArgs.findIndex((a) => !a.startsWith("--"));
const mode = firstPositional === -1 ? "add" : rawArgs[firstPositional];

const flags = new Map();
const argsForFlags =
	firstPositional === -1
		? rawArgs
		: rawArgs.filter((_, i) => i !== firstPositional);
for (let i = 0; i < argsForFlags.length; i += 1) {
	const arg = argsForFlags[i];
	if (!arg.startsWith("--")) continue;
	const [key, ...rest] = arg.slice(2).split("=");
	const value = rest.length > 0 ? rest.join("=") : (argsForFlags[i + 1] ?? "");
	flags.set(key, value);
}

const text = readConfig();
const entries = parseEntries(
	text.slice(arrayBounds(text).bodyStart, arrayBounds(text).bodyEnd),
);

// Prompting depends on the subcommand:
//   add    — Skip prompts only when both --title and --url are supplied.
//   edit   — Skip prompts when a field-changing option is supplied; --index alone
//            selects an entry but still prompts for changes.
//   remove — Use --index or prompt for an entry number.
const interactiveFlag = flags.has("interactive");
// These options control command flow without requesting field changes.
const NON_CONTENT_FLAGS = new Set(["index", "interactive", "dry-run"]);
const hasEditArgs = [...flags.keys()].some((k) => !NON_CONTENT_FLAGS.has(k));
const nonInteractive =
	!interactiveFlag &&
	(mode === "edit" ? hasEditArgs : flags.has("title") && flags.has("url"));

const rl = nonInteractive ? null : createInterface({ input, output });
const ask = async (question, { required = false, fallback = "" } = {}) => {
	while (true) {
		const answer = (
			await rl.question(
				fallback ? `${question}（回车用 ${fallback}）: ` : `${question}: `,
			)
		).trim();
		if (answer) return answer;
		if (fallback) return fallback;
		if (!required) return "";
		console.log("  这一项是必填的，请重新输入。");
	}
};

/** Prefer command-line values and fall back to defaults without prompting in noninteractive mode. */
const askOrFlag = async (flagName, question, options = {}) => {
	if (flags.has(flagName)) return flags.get(flagName);
	if (nonInteractive) return options.fallback ?? "";
	return ask(question, options);
};

if (mode === "list") {
	if (entries.length === 0) {
		console.log("当前没有任何友链。用 `pnpm friend` 添加。");
	} else {
		console.log(`共 ${entries.length} 条友链：`);
		entries.forEach((title, i) => {
			console.log(`  ${i + 1}. ${title}`);
		});
	}
	process.exit(0);
}

if (mode === "remove") {
	if (entries.length === 0) {
		console.log("当前没有任何友链，无需移除。");
		rl?.close();
		process.exit(0);
	}
	entries.forEach((title, i) => {
		console.log(`  ${i + 1}. ${title}`);
	});
	const indexFlag = flags.get("index");
	if (indexFlag === undefined && !rl) {
		console.error("非交互模式下请用 --index=<序号> 指定要移除的友链。");
		process.exit(1);
	}
	const picked = Number.parseInt(
		indexFlag ?? (await ask("要移除第几条", { required: true })),
		10,
	);
	if (!Number.isInteger(picked) || picked < 1 || picked > entries.length) {
		console.error("序号无效。");
		rl?.close();
		process.exit(1);
	}
	const next = removeEntry(text, picked - 1);
	if (next === null) {
		console.error("移除失败。");
		rl?.close();
		process.exit(1);
	}
	fs.writeFileSync(CONFIG_PATH, next);
	console.log(`已移除「${entries[picked - 1]}」。`);
	rl?.close();
	process.exit(0);
}

// ---- Edit ----
if (mode === "edit") {
	if (entries.length === 0) {
		console.log("当前没有任何友链，请先用 `pnpm friend` 添加。");
		rl?.close();
		process.exit(0);
	}

	entries.forEach((title, i) => {
		console.log(`  ${i + 1}. ${title}`);
	});

	const indexFlag = flags.get("index");
	const picked = Number.parseInt(
		indexFlag ?? (await ask("要编辑第几条", { required: true })),
		10,
	);
	if (!Number.isInteger(picked) || picked < 1 || picked > entries.length) {
		console.error("序号无效。");
		rl?.close();
		process.exit(1);
	}

	const found = entryBlockAt(text, picked - 1);
	if (!found) {
		console.error("读取该条目失败。");
		rl?.close();
		process.exit(1);
	}
	const before = found.entry;
	console.log(`\n编辑「${before.title}」（直接回车 = 保持原值）\n`);

	// Default to the current value; in noninteractive mode change only explicitly supplied fields.
	const editField = async (flagName, question, current) => {
		if (flags.has(flagName)) return flags.get(flagName);
		if (nonInteractive) return current;
		const answer = (
			await rl.question(`${question}（回车保持「${current}」）: `)
		).trim();
		return answer === "" ? current : answer;
	};

	const next = {
		title: await editField("title", "站点名", before.title),
		siteurl: await editField("url", "站点地址", before.siteurl),
		imgurl: before.imgurl,
		desc: await editField("desc", "一句话描述", before.desc),
		tags: (
			await editField("tags", "分类标签（逗号分隔）", before.tags.join(","))
		)
			.split(/[,，]/)
			.map((t) => t.trim())
			.filter(Boolean),
		weight: Number.parseInt(
			await editField(
				"weight",
				"权重（数字越大越靠前）",
				String(before.weight),
			),
			10,
		),
		enabled: before.enabled,
		// Keep the current shape unless an option or interactive answer overrides it.
		shape: before.shape,
	};

	if (!/^https?:\/\//i.test(next.siteurl)) {
		console.error("站点地址必须以 http:// 或 https:// 开头。");
		rl?.close();
		process.exit(1);
	}
	if (!Number.isInteger(next.weight)) {
		console.error("权重必须是整数。");
		rl?.close();
		process.exit(1);
	}

	// Process a new avatar when --img is supplied; clear it explicitly with --remove-image.
	// In noninteractive mode, keep the current avatar if neither option is given.
	if (flags.has("remove-image")) {
		next.imgurl = "";
		console.log("  头像处理：已按要求清空（卡片显示首字母占位图）");
	} else if (flags.has("img")) {
		next.imgurl = await prepareAvatar(flags.get("img"), next.title);
	} else if (nonInteractive) {
		console.log(`  头像保持原值：${before.imgurl || "（空）"}`);
	} else {
		const answer = (
			await rl.question(
				`头像（回车保持「${before.imgurl || "空"}」，输入 removed 清空）: `,
			)
		).trim();
		if (answer === "removed" || answer === "清空") {
			next.imgurl = "";
			console.log("  头像处理：已清空");
		} else if (answer) {
			next.imgurl = await prepareAvatar(answer, next.title);
		}
	}

	// Enable or disable the entry.
	if (flags.has("disable")) next.enabled = false;
	else if (flags.has("enable")) next.enabled = true;
	else if (!nonInteractive) {
		const answer = (
			await rl.question(
				`是否启用（回车保持「${before.enabled ? "启用" : "停用"}」，输入 n 停用 / y 启用）: `,
			)
		).trim();
		if (/^n(o)?$/i.test(answer)) next.enabled = false;
		if (/^y(es)?$/i.test(answer)) next.enabled = true;
	}

	// Use an explicit avatar shape option or ask in interactive mode.
	if (flags.has("shape")) {
		const v = String(flags.get("shape")).toLowerCase();
		if (!["circle", "square"].includes(v)) {
			console.error("--shape 只能是 circle 或 square。");
			rl?.close();
			process.exit(1);
		}
		next.shape = v;
	} else if (flags.has("circle")) {
		next.shape = "circle";
	} else if (flags.has("square")) {
		next.shape = "square";
	} else if (!nonInteractive) {
		const answer = (
			await rl.question(
				`头像边框（回车保持「${before.shape === "circle" ? "圆形" : "方形圆角"}」，输入 c 圆形 / s 方形）: `,
			)
		).trim();
		if (/^c(ircle)?$/i.test(answer)) next.shape = "circle";
		if (/^s(quare)?$/i.test(answer)) next.shape = "square";
	}

	// Rename a self-hosted avatar with the site title so its filename stays in sync.
	if (next.title !== before.title && before.imgurl.startsWith("/friends/")) {
		const oldPath = path.join("public", before.imgurl);
		if (fs.existsSync(oldPath)) {
			const ext = path.extname(before.imgurl).replace(/^\./, "");
			const newName = safeFileName(next.title, ext);
			const newRel = `/friends/${newName}`;
			if (
				newRel !== before.imgurl &&
				!fs.existsSync(path.join("public", newRel))
			) {
				fs.renameSync(oldPath, path.join("public", newRel));
				next.imgurl = newRel;
				console.log(`  头像文件改名：${before.imgurl} → ${newRel}`);
			}
		}
	}

	const updated = replaceEntryAt(text, picked - 1, next);
	if (updated === null) {
		console.error("写入失败。");
		rl?.close();
		process.exit(1);
	}
	fs.writeFileSync(CONFIG_PATH, updated);

	console.log("\n=== 修改结果 ===");
	const rows = [
		["站点名", before.title, next.title],
		["站点地址", before.siteurl, next.siteurl],
		["头像", before.imgurl || "（空）", next.imgurl || "（空）"],
		["描述", before.desc, next.desc],
		["标签", before.tags.join(","), next.tags.join(",")],
		["权重", String(before.weight), String(next.weight)],
		["启用", before.enabled ? "是" : "否", next.enabled ? "是" : "否"],
		[
			"头像边框",
			before.shape === "circle" ? "圆形" : "方形圆角",
			next.shape === "circle" ? "圆形" : "方形圆角",
		],
	];
	let changed = 0;
	for (const [label, from, to] of rows) {
		if (from === to) continue;
		changed += 1;
		console.log(`  ${label}: ${from} → ${to}`);
	}
	if (changed === 0) console.log("  （没有任何字段发生变化）");
	console.log(
		`\n已更新 ${path.relative(process.cwd(), CONFIG_PATH)} 中第 ${picked} 条。`,
	);
	console.log("本地 `pnpm dev` 可直接看到效果，推送后线上生效。");
	rl?.close();
	process.exit(0);
}

// ---- Add ----
if (!nonInteractive)
	console.log("添加友链（直接回车表示留空 / 使用默认值，Ctrl+C 取消）\n");

const title =
	flags.get("title") ?? (await ask("站点名（必填）", { required: true }));
const siteurl =
	flags.get("url") ??
	(await ask("站点地址（必填，如 https://example.com）", { required: true }));
if (!/^https?:\/\//i.test(siteurl)) {
	console.error("站点地址必须以 http:// 或 https:// 开头。");
	rl?.close();
	process.exit(1);
}
let imgurl = await askOrFlag(
	"img",
	"头像图片（本地文件路径 / 远程 URL / 以 / 开头的站内路径）",
	{
		fallback: "",
	},
);
imgurl = await prepareAvatar(imgurl, title);
const desc = await askOrFlag("desc", "一句话描述", { fallback: "" });
const tagsRaw = await askOrFlag("tags", "分类标签，逗号分隔", {
	fallback: "Blog",
});
const weightRaw = await askOrFlag("weight", "权重（数字越大越靠前）", {
	fallback: "10",
});

const weight = Number.parseInt(weightRaw, 10);
if (!Number.isInteger(weight)) {
	console.error("权重必须是整数。");
	rl?.close();
	process.exit(1);
}

// Accept --shape=circle|square or the shorthand --circle / --square.
const shapeFlag = flags.has("shape")
	? String(flags.get("shape")).toLowerCase()
	: flags.has("circle")
		? "circle"
		: flags.has("square")
			? "square"
			: "square";
if (!["circle", "square"].includes(shapeFlag)) {
	console.error("--shape 只能是 circle 或 square。");
	rl?.close();
	process.exit(1);
}
const entryShape = shapeFlag;

const entry = {
	title,
	imgurl,
	desc,
	siteurl,
	tags: tagsRaw
		.split(/[,，]/)
		.map((t) => t.trim())
		.filter(Boolean),
	weight,
	shape: entryShape,
};

const before = parseEntries(
	text.slice(arrayBounds(text).bodyStart, arrayBounds(text).bodyEnd),
);
if (before.includes(entry.title)) {
	if (nonInteractive) {
		console.error(`已存在同名友链「${entry.title}」，已跳过。`);
		process.exit(1);
	}
	const ok = await ask(`已存在同名友链「${entry.title}」，仍要添加吗？(y/N)`, {
		fallback: "n",
	});
	if (!/^y(es)?$/i.test(ok)) {
		console.log("已取消。");
		rl?.close();
		process.exit(0);
	}
}

fs.writeFileSync(CONFIG_PATH, appendEntry(text, entry));
console.log(`\n已写入 ${path.relative(process.cwd(), CONFIG_PATH)}：`);
console.log(renderEntry(entry));
console.log("本地 `pnpm dev` 可直接看到效果，推送后线上生效。");
rl?.close();
