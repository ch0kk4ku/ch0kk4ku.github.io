import { decode } from "./decode";
import { execute } from "./execute";
import type { Analysis } from "./types";

export { decode } from "./decode";
export { PickleFailure } from "./errors";
export type { ExecuteResult } from "./execute";
export { execute } from "./execute";
export { OPCODE_BY_CODE, OPCODE_BY_NAME, OPCODES, opcodeMeta } from "./opcodes";
export { PRESET_MAP, PRESETS } from "./presets";
export type {
	Analysis,
	DecodeResult,
	ErrorType,
	FrameInfo,
	InstrArg,
	Instruction,
	MachineState,
	NodeId,
	OpcodeMeta,
	Preset,
	SimError,
	Step,
	ValueKind,
	ValueNode,
} from "./types";
export type { TaggedValue } from "./values";
export {
	canonicalKey,
	nodeTypeName,
	pyFloatRepr,
	pyStrRepr,
	reprOf,
	taggedTree,
} from "./values";

/**
 * 解析十六进制文本：允许空白、逗号、分号、冒号、下划线、`0x` 与 `\x` 前缀。
 * 其它字符直接报错，避免“看起来载入了其实被静默丢弃”。
 */
export function parseHex(input: string): Uint8Array {
	const stripped = input.replace(/0x/gi, "").replace(/\\x/gi, "");
	const bad = stripped.match(/[^0-9a-fA-F\s,;:_-]/);
	if (bad) {
		throw new Error(`无法识别的十六进制字符 “${bad[0]}”`);
	}
	const cleaned = stripped.replace(/[^0-9a-fA-F]/g, "");
	if (cleaned.length % 2 !== 0) {
		throw new Error("十六进制字符个数必须是偶数（每个字节两位）");
	}
	const bytes = new Uint8Array(cleaned.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

/** 字节 → 十六进制串（空格分隔，便于阅读） */
export function formatHex(bytes: Uint8Array): string {
	const parts: string[] = [];
	for (const byte of bytes) parts.push(byte.toString(16).padStart(2, "0"));
	return parts.join(" ");
}

/**
 * 一步到位：字节 → 指令 → 栈机快照。
 * 这是 UI 与模型层之间唯一的入口。
 */
export function analyze(input: string | Uint8Array): Analysis {
	const bytes = typeof input === "string" ? parseHex(input) : input;
	const decoded = decode(bytes);
	const executed = execute(decoded.instructions);
	return {
		bytes,
		instructions: decoded.instructions,
		steps: executed.steps,
		initial: executed.initial,
		initialNodes: executed.initialNodes,
		result: executed.result,
		error: decoded.error ?? executed.error,
		trailing: decoded.trailing,
		proto: executed.proto,
		maxStack: executed.maxStack,
	};
}
