import type { MusicPlayerConfig } from "../types/musicConfig";

// 音乐播放器配置
export const musicPlayerConfig: MusicPlayerConfig = {
	// Show a music-note button in the upper-right navbar that opens the player panel.
	showInNavbar: true,

	// 是否在侧边栏显示音乐播放器组件
	showInSidebar: false,

	// 使用方式："meting" 使用 Meting API，"local" 使用本地音乐列表
	mode: "meting",

	// 默认音量 (0-1)
	volume: 0.7,

	// 播放模式：'list'=列表循环, 'one'=单曲循环, 'random'=随机播放
	playMode: "list",

	// 是否显启用歌词
	showLyrics: true,

	// Meting API 配置
	meting: {
		// Meting API 地址
		// Endpoint test results:
		// - The theme's default endpoint, https://api.i-meto.com/meting/api, returned HTTP 401.
		// - api.injahow.cn worked but cached the old playlist (7 tracks instead of 8 after an update).
		// - api.moeyao.cn reflected playlist changes promptly, so it is the primary API.
		// Keep the theme's cache-busting &r=:r parameter; the player replaces :r with a random number.
		api: "https://api.moeyao.cn/meting/?server=:server&type=:type&id=:id&r=:r",
		// 音乐平台：netease=网易云音乐, tencent=QQ音乐, kugou=酷狗音乐, xiami=虾米音乐, baidu=百度音乐
		server: "tencent",
		// 类型：song=单曲, playlist=歌单, album=专辑, search=搜索, artist=艺术家
		// QQ Music (tencent) supports playlist, song, and album, but not search or artist.
		type: "playlist",
		// QQ Music playlist ID.
		// In testing, all eight tracks returned full audio, lyrics, and cover art.
		id: "9793910675",
		// Optional auth token for self-hosted Meting APIs with VIP support. Public APIs do not use it.
		auth: "",
		// 备用 API 配置（当主 API 失败时使用）
		// Use injahow only as a fallback because it caches playlists. Omit i-meto (unavailable) and meting.js.org (HTTP 404).
		fallbackApis: [
			"https://api.injahow.cn/meting/?server=:server&type=:type&id=:id&r=:r",
		],
	},

	// 本地音乐配置（当 mode 为 'local' 时使用）
	// 1. 支持传入歌词文件的路径
	// lrc: "/assets/music/lrc/使一颗心免于哀伤-哼唱.lrc",
	// 2. 或者直接填入歌词字符串内容
	// lrc: "[00:00.00]歌词内容...",
	local: {
		playlist: [
			{
				name: "使一颗心免于哀伤",
				artist: "知更鸟 / HOYO-MiX / Chevy",
				url: "/assets/music/使一颗心免于哀伤-哼唱.mp3",
				cover: "/assets/music/cover/109951169585655912.webp",
				lrc: "",
			},
		],
	},
};
