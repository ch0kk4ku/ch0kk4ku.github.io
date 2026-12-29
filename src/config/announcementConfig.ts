import type { AnnouncementConfig } from "../types/announcementConfig";

export const announcementConfig: AnnouncementConfig = {
	// 公告标题，留空则走i18n默认标题
	title: "更新计划",

	// 公告内容
	// ⚠️ 占位符：改成你自己的公告，或把整块 link 的 enable 设为 false
	content: "接下来预计有一篇杂谈和一篇web笔记，虽然但是大概率是明年的事了。",

	// 是否允许用户关闭公告
	closable: false,

	link: {
		// 启用链接
		enable: false,
		// 链接文本
		text: "了解更多",
		// 链接 URL
		url: "/about/",
		// 内部链接
		external: false,
	},
};
