/**
 * pickle 模拟器的公共类型。
 *
 * 分层约定（便于单独调试）：
 *   bytes --decode()--> Instruction[]  （纯字节解析，不依赖栈）
 *   Instruction[] --execute()--> Step[]（纯栈机，不依赖 DOM）
 *   Step[] --UI--> 视图（Svelte 只消费 Step/ValueNode，不认识 pickle 字节）
 */

/** 值节点 id。节点表在每步快照里是不可变映射，UI 只按 id 取渲染所需数据。 */
export type NodeId = number;

/** 模拟出的 Python 值。容器元素一律存 NodeId，方便做共享引用与环。 */
export type ValueNode =
	| { id: NodeId; kind: "none" }
	| { id: NodeId; kind: "bool"; value: boolean }
	| { id: NodeId; kind: "int"; value: bigint }
	| { id: NodeId; kind: "float"; value: number }
	| { id: NodeId; kind: "str"; value: string }
	| { id: NodeId; kind: "bytes"; value: Uint8Array }
	| { id: NodeId; kind: "bytearray"; value: Uint8Array }
	| { id: NodeId; kind: "list"; items: NodeId[] }
	| { id: NodeId; kind: "tuple"; items: NodeId[] }
	| { id: NodeId; kind: "dict"; entries: Array<[NodeId, NodeId]> }
	| { id: NodeId; kind: "set"; items: NodeId[]; frozen: boolean }
	/** find_class 的结果，不真正 import，只保留符号。 */
	| { id: NodeId; kind: "global"; module: string; name: string }
	/** REDUCE 的结果：callable + 位置参数元组（+ 可选关键字参数）。 */
	| { id: NodeId; kind: "call"; target: NodeId; args: NodeId; kwargs?: NodeId }
	/** 实例对象：由 NEWOBJ / NEWOBJ_EX / INST / OBJ 构造，BUILD 会写入 state。 */
	| {
			id: NodeId;
			kind: "object";
			cls: NodeId;
			args?: NodeId;
			kwargs?: NodeId;
			state?: NodeId;
			slotState?: NodeId;
			/** 构造路径：new / newobj_ex / init(INST、OBJ) */
			via: "new" | "newobj_ex" | "init";
	  };

export type ValueKind = ValueNode["kind"];

/** 指令参数：解码阶段一次性解析好，执行阶段不再碰字节。 */
export type InstrArg =
	| { kind: "none" }
	/** 无符号定长整数（BININT1/BININT2/PROTO 等） */
	| { kind: "uint"; value: number }
	/** 有符号/大整数（BININT、BININT1、BININT2、LONG、LONG1、LONG4、INT），pyBool 用于 INT 的 I01/I00 */
	| { kind: "int"; value: bigint; pyBool?: boolean }
	| { kind: "float"; value: number }
	| { kind: "bytes"; value: Uint8Array }
	| { kind: "str"; value: string }
	/** STRING/UNICODE 这类以换行结尾、已按 pickle.py 规则解码的文本 */
	| { kind: "line"; value: string }
	/** GLOBAL/INST 的 module、name 两行 */
	| { kind: "lines"; value: [string, string] }
	/** EXT1/EXT2/EXT4 的扩展码 */
	| { kind: "extcode"; value: number };

export interface Instruction {
	index: number;
	/** 绝对字节偏移（含 frame 内偏移换算），与 pickle.py / pickletools 的 pos 对齐 */
	offset: number;
	/** 参数读取完后的绝对偏移 */
	end: number;
	code: number;
	name: string;
	arg: InstrArg;
	/** 原始字节（opcode + 参数），用于 UI 的十六进制展示 */
	raw: Uint8Array;
	/** FRAME 序号，-1 表示不在任何 frame 内 */
	frame: number;
}

export interface FrameInfo {
	index: number;
	/** 帧头结束后的数据起点（绝对偏移） */
	start: number;
	size: number;
	/** 已消费字节 */
	used: number;
}

export interface MachineState {
	/** 当前栈，栈底在左 */
	stack: NodeId[];
	/** MARK 之前的栈帧，越靠后越新 */
	metastack: NodeId[][];
	/** memo：索引 -> 节点 id（null 表示该索引未使用） */
	memo: Array<NodeId | null>;
	proto: number;
	frame: FrameInfo | null;
	/** 已消费字节数（绝对偏移） */
	pos: number;
}

export type ErrorType =
	| "UnpicklingError"
	| "ValueError"
	| "TypeError"
	| "AttributeError"
	| "IndexError"
	| "EOFError"
	| "struct.error"
	| "UnicodeDecodeError";

export interface SimError {
	type: ErrorType;
	message: string;
	/** 出错指令的绝对偏移（能定位时） */
	offset?: number;
}

export interface Step {
	index: number;
	instruction: Instruction;
	before: MachineState;
	after: MachineState;
	/** 本步节点的不可变快照（容器被改写时整体替换节点对象，旧快照不受影响） */
	nodes: ReadonlyMap<NodeId, ValueNode>;
	/** 本步新增/替换的节点 id */
	touched: NodeId[];
	/** 中文说明，属于模型层数据（便于脱离 UI 调试） */
	note: string;
	error?: SimError;
}

export interface DecodeResult {
	instructions: Instruction[];
	error?: SimError;
	/** STOP 之后的剩余字节数（未执行） */
	trailing: number;
}

export interface Analysis {
	bytes: Uint8Array;
	instructions: Instruction[];
	steps: Step[];
	initial: MachineState;
	initialNodes: ReadonlyMap<NodeId, ValueNode>;
	/** STOP 弹出的最终值 */
	result: NodeId | null;
	error?: SimError;
	trailing: number;
	proto: number;
	maxStack: number;
}

export interface OpcodeMeta {
	code: number;
	name: string;
	proto: number;
	/** 参数说明（UI 展示用） */
	arg: string;
	/** 中文含义 */
	doc: string;
	/** 栈效果描述，例如 "…, a, b → …, tuple(a, b)" */
	effect: string;
}

export interface Preset {
	key: string;
	label: string;
	/** 说明，UI 里显示在预设选择器旁 */
	hint: string;
	hex: string;
}
