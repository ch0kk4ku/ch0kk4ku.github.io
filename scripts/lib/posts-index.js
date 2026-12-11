/**
 * 文章索引：给「内链校验」与「导入时的内链映射」共用。
 *
 * 关键：主题的 remark-wiki-link 插件按 **文件路径 / frontmatter.slug** 解析内链，
 * 不按标题解析。所以这里同时建两份索引：
 *   - bySlug：内链合法目标（文件名或 frontmatter.slug）
 *   - byTitle：仅用于"帮用户把标题映射成 slug"，直接写标题在内链里是不生效的
 */
import fs from "node:fs";
import path from "node:path";

const POSTS_DIR = path.resolve("src/content/posts");

/** 归一化：去括号前缀、小写、去掉标点与空白，便于宽松比对 */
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

/** 构建索引 */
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
		// 文件名（不含目录）也允许直接命中，贴近 Obsidian 的"按名字找"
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

/** 解析 [[目标|别名#小节]] 内部字符串 */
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

/** 找一个内链目标对应的文章：先按 slug，再按标题归一化宽松匹配 */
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
 * 按「正文内容」找已有文章，用于识别"笔记改名/换标题了，但其实是同一篇"。
 *
 * 为什么不能只靠标题：Obsidian 里标题就是文件名，一旦改名，新标题和旧文章标题
 * 完全不同，标题匹配必然失败。而正文几乎没变，所以用内容比对。
 *
 * 算法：把正文切成"有效行"集合（去空行、去图片行、去 frontmatter、归一化），
 * 用 交集 / 较短一方 的行数 作为重合率（containment），对增删内容更宽容。
 * 实测：同一篇 100%，其它文章均 <5%，区分度足够。
 */
export function bodyLinesOf(text) {
	const body = String(text ?? "").replace(/^---[\s\S]*?\n---\r?\n?/, "");
	const set = new Set();
	for (const raw of body.split(/\r?\n/)) {
		const line = raw.trim().toLowerCase();
		if (line.length < 6) continue;
		// 图片行会被改写（![[a.png]] → ![](/assets/.../01-a.png)），不参与比对
		if (/^!\[/.test(line)) continue;
		set.add(line);
	}
	return set;
}

export function findPostByContent(index, text, options = {}) {
	const threshold = options.threshold ?? 0.55;
	const minLines = options.minLines ?? 8;

	const mine = bodyLinesOf(text);
	if (mine.size < minLines) return null; // 太短，内容比对不可靠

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
 * 按「文章标题」找已有文章，用于识别"笔记改名了但其实是同一篇"。
 *
 * 场景：Obsidian 里笔记的标题就是文件名，改标题等于改文件名，重新导入时
 * 由文件名派生的 slug 会变，脚本会误以为这是新文章。这里用标题找回来。
 *
 * 只在结果唯一时才返回；同名多篇（歧义）返回 null，避免猜错。
 */
export function findPostByTitle(index, title) {
	const wanted = String(title ?? "").trim();
	if (!wanted) return null;

	// 1) 标题完全相同（忽略大小写）
	const exact = index.posts.filter(
		(p) => p.title && p.title.toLowerCase() === wanted.toLowerCase(),
	);
	if (exact.length === 1) return exact[0];
	if (exact.length > 1) return null;

	// 2) 归一化后相同（忽略空格、标点、全半角括号等）
	const nk = normalizeKey(wanted);
	if (!nk) return null;
	const fuzzy = index.posts.filter((p) => {
		const byTitle = p.title ? normalizeKey(p.title) : "";
		const bySlug = normalizeKey(p.slug);
		return byTitle === nk || bySlug === nk;
	});
	return fuzzy.length === 1 ? fuzzy[0] : null;
}
