import type { Preset } from "./types";

/**
 * 内置示例。十六进制都由本机 CPython 3.12 的 pickle.dumps 直接产出，
 * 可以在 Python 里用 `bytes.fromhex(...)` 还原后与界面逐字节对照。
 */
export const PRESETS: Preset[] = [
	{
		key: "basic",
		label: "基础数据（协议 4）",
		hint: "FRAME + MEMOIZE + SETITEMS：最常见的 dict/list/str/int 组合",
		hex: "80049549000000000000007d94288c046e616d65948c067069636b6c65948c0474616773945d94288c05737461636b948c046d656d6f94658c016e944b038c026f6b94888c0270699447400c000000000000752e",
	},
	{
		key: "memo",
		label: "共享引用（memo）",
		hint: "同一个 list 被 memo 记住后复用：BINGET 让两个位置指向同一个对象",
		hex: "80049511000000000000005d94285d948c0473616d6594616801652e",
	},
	{
		key: "recursive",
		label: "自引用列表",
		hint: "先把空 list 存进 memo，再 APPEND 自己：反序列化出的对象含环",
		hex: "80049506000000000000005d946800612e",
	},
	{
		key: "rce0",
		label: "RCE 载荷（协议 0）",
		hint: "GLOBAL + REDUCE：os.system 被当作可调用对象调用，这是最经典的 pickle 反序列化利用面",
		hex: "636f730a73797374656d0a2853276563686f2070776e6564270a74522e",
	},
	{
		key: "rce4",
		label: "RCE 载荷（协议 4）",
		hint: "STACK_GLOBAL 从栈上取 module/name，字符串不再出现在明文行里",
		hex: "80048c026f738c0673797374656d938c0a6563686f2070776e656485522e",
	},
	{
		key: "widget",
		label: "实例与状态（BUILD）",
		hint: "NEWOBJ 建空对象，BUILD 再把 __dict__ 写回去；注意 stack 上只留一个对象",
		hex: "80049538000000000000008c085f5f6d61696e5f5f948c065769646765749493942981947d94288c056c6162656c948c0464656d6f948c05636f756e74944b0375622e",
	},
];

export const PRESET_MAP: ReadonlyMap<string, Preset> = new Map(
	PRESETS.map((preset) => [preset.key, preset]),
);
