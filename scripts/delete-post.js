/**
 * Delete a post and its dedicated image directory.
 *
 * Usage:
 *   pnpm delete-post <slug or .md file path>
 *   pnpm delete-post <slug> --yes            Skip confirmation
 *   pnpm delete-post <slug> --keep-images    Delete the post but keep its images
 *   pnpm delete-post <slug> --dry-run        Show what would be deleted without deleting it
 *
 * Safeguards:
 *   - Print the title, post size, image count, and total image size before deletion.
 *   - Require a `y` confirmation by default unless `--yes` is passed.
 *   - Delete only one post under the posts directory and its images; leave other files alone.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const POSTS_DIR = path.resolve("src/content/posts");
const IMAGES_ROOT = path.resolve("public/assets/images/posts");

const argv = process.argv.slice(2);
const flags = new Set(
	argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2)),
);
const positional = argv.filter((a) => !a.startsWith("--"));
const target = positional[0];

if (!target) {
	console.error(
		"用法: pnpm delete-post <slug 或 .md 文件路径> [--yes] [--keep-images] [--dry-run]",
	);
	process.exit(1);
}

// Accept a slug (e.g. tsctf-2026-writeup) or an absolute or relative Markdown path.
let postPath;
if (/\.mdx?$/i.test(target)) {
	postPath = path.resolve(target);
} else {
	postPath = path.join(POSTS_DIR, `${target}.md`);
	if (!fs.existsSync(postPath)) {
		const mdx = path.join(POSTS_DIR, `${target}.mdx`);
		if (fs.existsSync(mdx)) postPath = mdx;
	}
}

if (!fs.existsSync(postPath)) {
	console.error(`找不到文章：${target}`);
	process.exit(1);
}

// Require the target to be under the posts directory to avoid deleting unrelated files.
const rel = path.relative(POSTS_DIR, postPath);
if (rel.startsWith("..") || path.isAbsolute(rel)) {
	console.error(`拒绝删除 posts 目录之外的文件：${postPath}`);
	process.exit(1);
}

const slug = path.basename(postPath, path.extname(postPath));
const text = fs.readFileSync(postPath, "utf8");
const title = text.match(/^title:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim() ?? slug;
const published = text.match(/^published:\s*(.+)$/m)?.[1]?.trim() ?? "?";
const bytes = fs.statSync(postPath).size;

const imageDir = path.join(IMAGES_ROOT, slug);
const imageFiles = fs.existsSync(imageDir)
	? fs
			.readdirSync(imageDir)
			.filter((f) => fs.statSync(path.join(imageDir, f)).isFile())
	: [];
const imageBytes = imageFiles.reduce(
	(sum, f) => sum + fs.statSync(path.join(imageDir, f)).size,
	0,
);

console.log("将要删除：");
console.log(`  文章：${path.relative(process.cwd(), postPath)}`);
console.log(`  标题：${title}`);
console.log(`  发布：${published}`);
console.log(`  正文：${(bytes / 1024).toFixed(1)} KB`);
if (flags.has("keep-images")) {
	console.log("  图片目录：保留（--keep-images）");
} else if (imageFiles.length > 0) {
	console.log(
		`  图片目录：${path.relative(process.cwd(), imageDir)}（${imageFiles.length} 张，${(imageBytes / 1024).toFixed(1)} KB）`,
	);
} else {
	console.log("  图片目录：（无）");
}

if (flags.has("dry-run")) {
	console.log("\n[dry-run] 未删除任何文件。");
	process.exit(0);
}

// Confirm deletion.
if (!flags.has("yes")) {
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	const answer = await new Promise((resolve) => {
		rl.question("\n确认删除？此操作不可撤销（y/N）: ", resolve);
	});
	rl.close();
	if (!/^y(es)?$/i.test(String(answer).trim())) {
		console.log("已取消。");
		process.exit(0);
	}
}

fs.rmSync(postPath, { force: true });
console.log(`\n✔ 已删除文章 ${path.relative(process.cwd(), postPath)}`);

if (!flags.has("keep-images") && fs.existsSync(imageDir)) {
	fs.rmSync(imageDir, { recursive: true, force: true });
	console.log(`✔ 已删除图片目录 ${path.relative(process.cwd(), imageDir)}`);
}

// Regenerate LQIPs; report a failure without undoing the deletion.
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
const lqip = spawnSync(npxCmd, ["tsx", "scripts/generate-lqips.ts"], {
	stdio: "ignore",
});
if (lqip.status === 0) {
	console.log("✔ LQIP 已重新生成");
} else {
	console.log("提示：LQIP 未自动生成，可稍后运行 pnpm lqips");
}
console.log("提示：记得 git add -A && git commit 记录这次删除。");
