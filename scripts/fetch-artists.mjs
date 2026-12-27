/**
 * Fetch artist details, aliases, popular songs, and compressed portraits for the About page gallery.
 *
 * Usage:
 *   pnpm artists              Fetch all artists, skipping existing images
 *   pnpm artists --force      Download images again
 *   pnpm artists --dry-run    Print results without writing files
 *
 * Design notes:
 *  1. Run this on demand, never during the build. The NetEase Cloud Music API
 *     can return code 406 when requests arrive too quickly.
 *  2. Preserve manually edited `picks` (song recommendations) in artists.json.
 *     Use fetched data to fill missing or new fields without overwriting those picks.
 *  3. Crop portraits to squares and save them as WebP files in public/artists/.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const DATA_FILE = path.resolve("src/data/artists.json");
const IMG_DIR = path.resolve("public/artists");

const argv = process.argv.slice(2);
const FORCE = argv.includes("--force");
const DRY = argv.includes("--dry-run");

/** Artists to fetch: `key` is a stable identifier for files and data; `query` is the search term. */
// Only fetch the five artists mentioned on the page. Sana and Kano no longer appear there.
const ARTISTS = [
	{ key: "xu-song", query: "许嵩" },
	{ key: "zhang-yu-sheng", query: "张雨生" },
	{ key: "fang-da-tong", query: "方大同" },
	{ key: "zhou-chuan-xiong", query: "周传雄" },
	{ key: "dazbee", query: "Dazbee" },
];

const PHOTO_SIZE = 480; // Cards display at about 153 px; 480 px covers 2x and 3x screens.
const PICKS_PER_ARTIST = 4;
const TIMEOUT = 25000;
const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET with backoff: wait and retry when the API returns rate-limit code 406. */
async function getJson(url, { retries = 5, baseDelay = 15000 } = {}) {
	for (let attempt = 1; attempt <= retries; attempt++) {
		try {
			const r = await fetch(url, {
				headers: { "User-Agent": UA, Referer: "https://music.163.com/" },
				signal: AbortSignal.timeout(TIMEOUT),
			});
			const text = await r.text();
			let json = null;
			try {
				json = JSON.parse(text);
			} catch {}
			// Rate limited.
			if (json?.code === 406) {
				const wait = baseDelay * attempt;
				console.log(
					`      ⏳ 触发限流，等待 ${(wait / 1000).toFixed(0)}s 后重试（第 ${attempt}/${retries} 次）`,
				);
				await sleep(wait);
				continue;
			}
			if (!json) {
				console.log(`      ⚠ 非 JSON 响应：${text.slice(0, 80)}`);
				return null;
			}
			return json;
		} catch (e) {
			console.log(
				`      ⚠ 请求失败（${e.message}），第 ${attempt}/${retries} 次`,
			);
			await sleep(baseDelay);
		}
	}
	return null;
}

/** Return the first artist matching the search query. */
async function searchArtist(query) {
	const url = `https://music.163.com/api/search/get/web?csrf_token=&s=${encodeURIComponent(query)}&type=100&offset=0&total=true&limit=5`;
	const json = await getJson(url);
	return (json?.result?.artists ?? [])[0] ?? null;
}

/** Fetch the artist's top songs by popularity. */
async function topSongs(artistId, limit = PICKS_PER_ARTIST) {
	const url = `https://music.163.com/api/artist/top/song?id=${artistId}&limit=${limit}`;
	const json = await getJson(url, { retries: 3 });
	const songs = json?.songs ?? [];
	// Sort by descending popularity because the API sometimes returns unsorted results.
	const sorted = [...songs].sort(
		(a, b) => (b.pop ?? b.popularity ?? 0) - (a.pop ?? a.popularity ?? 0),
	);
	const names = [];
	for (const s of sorted) {
		const name = String(s.name ?? "").trim();
		if (name && !names.includes(name)) names.push(name);
		if (names.length >= limit) break;
	}
	return names;
}

/** Download the portrait and convert it to a square WebP image. */
async function fetchPhoto(picUrl, key) {
	const outFile = path.join(IMG_DIR, `${key}.webp`);
	if (fs.existsSync(outFile) && !FORCE) {
		return {
			file: `/artists/${key}.webp`,
			skipped: true,
			bytes: fs.statSync(outFile).size,
		};
	}
	const src = String(picUrl).split("?")[0];
	const r = await fetch(src, {
		headers: { "User-Agent": UA, Referer: "https://music.163.com/" },
		signal: AbortSignal.timeout(TIMEOUT),
	});
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const buf = Buffer.from(await r.arrayBuffer());
	const meta = await sharp(buf).metadata();
	// Most images are 1.2:1 landscape; align the square crop to the top to keep faces in frame.
	const out = await sharp(buf)
		.resize(PHOTO_SIZE, PHOTO_SIZE, { fit: "cover", position: "top" })
		.webp({ quality: 82 })
		.toBuffer();
	if (!DRY) {
		fs.mkdirSync(IMG_DIR, { recursive: true });
		fs.writeFileSync(outFile, out);
	}
	return {
		file: `/artists/${key}.webp`,
		skipped: false,
		from: `${meta.width}×${meta.height} ${meta.format} ${(buf.length / 1024).toFixed(0)} KB`,
		bytes: out.length,
	};
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

console.log("抓取歌手素材（接口有频率限制，每步之间会等待）\n");

// Load existing data to preserve manually edited picks.
let existing = [];
if (fs.existsSync(DATA_FILE)) {
	try {
		existing = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
		console.log(
			`已读取现有数据：${existing.length} 位（其中的推荐歌曲将保留）\n`,
		);
	} catch {
		console.log("⚠ 现有 artists.json 无法解析，将重建\n");
	}
}
const existingByKey = new Map(existing.map((a) => [a.key, a]));

const results = [];
for (const { key, query } of ARTISTS) {
	console.log(`── ${query} ──`);
	const before = existingByKey.get(key);

	const artist = await searchArtist(query);
	if (!artist) {
		console.log("  ✘ 未找到，跳过");
		if (before) results.push(before);
		await sleep(4000);
		continue;
	}
	console.log(
		`  ✔ ${artist.name}（别名：${(artist.alias ?? []).join(" / ") || "无"}）id=${artist.id}`,
	);

	let photo = null;
	try {
		photo = await fetchPhoto(artist.picUrl, key);
		console.log(
			photo.skipped
				? `  · 图片已存在，跳过（${(photo.bytes / 1024).toFixed(1)} KB）—— 用 --force 可重新下载`
				: `  · 图片 ${photo.from} → 方形 ${PHOTO_SIZE}×${PHOTO_SIZE} webp ${(photo.bytes / 1024).toFixed(1)} KB`,
		);
	} catch (e) {
		console.log(`  ✘ 图片失败：${e.message}`);
	}

	await sleep(3000);
	const picks = await topSongs(artist.id);
	console.log(`  · 热门歌曲：${picks.join("、") || "（未取到）"}`);

	// Keep existing picks when the list is nonempty.
	const keptPicks =
		Array.isArray(before?.picks) && before.picks.length > 0
			? before.picks
			: null;
	if (keptPicks)
		console.log(`  · 保留你已编辑的推荐歌曲：${keptPicks.join("、")}`);
	else if (picks.length === 0 && before?.picks?.length)
		console.log("  · 接口未返回歌曲，沿用旧值");

	results.push({
		key,
		name: artist.name ?? query,
		alias: (artist.alias ?? [])[0] ?? "",
		photo: photo?.file ?? before?.photo ?? "",
		artistId: artist.id,
		picks: keptPicks ?? (picks.length > 0 ? picks : (before?.picks ?? [])),
	});

	await sleep(4000);
}

if (DRY) {
	console.log("\n--dry-run：以下内容未写入文件\n");
	console.log(JSON.stringify(results, null, "\t"));
} else {
	fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
	// Use tabs and a trailing newline to match Biome and avoid formatting churn
	// after each fetch.
	fs.writeFileSync(DATA_FILE, `${JSON.stringify(results, null, "\t")}\n`);
	console.log(
		`\n✔ 已写入 ${path.relative(process.cwd(), DATA_FILE)}（${results.length} 位歌手）`,
	);
	console.log(`  图片目录：${path.relative(process.cwd(), IMG_DIR)}`);
	console.log(
		"\n提示：想换成自己推荐的歌曲，直接编辑 artists.json 里各条目的 picks 数组即可；",
	);
	console.log("      之后再跑 pnpm artists 不会覆盖你改过的 picks。");
}
