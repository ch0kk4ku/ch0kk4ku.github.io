import type { AnalyticsConfig } from "../types/analyticsConfig";

// Analytics configuration. Leave all IDs blank to avoid loading third-party analytics scripts.
// Data is reported only after an ID is configured.
// Privacy-sensitive options that would take effect once an ID is set are disabled below.
export const analyticsConfig: AnalyticsConfig = {
	// Google Analytics ID
	googleAnalyticsId: "",
	// Microsoft Clarity ID
	microsoftClarityId: "",
	// Umami 统计配置
	umamiAnalytics: {
		// Umami Website ID
		websiteId: "",
		// Umami JS地址，支持使用自建
		scriptUrl: "https://cloud.umami.is/script.js",
		// Umami 会话回放脚本地址，支持使用自建
		replaysScriptUrl: "https://cloud.umami.is/recorder.js",
		// Track which external links visitors click.
		trackOutboundLinks: false,
		// 是否收集浏览器性能指标
		collectWebVitals: false,
		// Session replay records visitor activity and is off by default for privacy.
		replays: {
			enabled: false,
			sampleRate: 0.15,
			maskLevel: "strict",
			maxDuration: 300000,
			blockSelector: "",
		},
	},
	// 51la 统计配置
	// The upstream template enables session recording and event analytics by default.
	// To use 51la without that extra data collection, set Id and keep autoTrack and screenRecord false.
	la51Analytics: {
		Id: "",
		sdkUrl: "",
		ck: "",
		autoTrack: false,
		hashMode: false,
		// Record visitor sessions. Off by default.
		screenRecord: false,
	},
};
