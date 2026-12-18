import { PickleFailure } from "./errors";
import type {
	ErrorType,
	FrameInfo,
	Instruction,
	MachineState,
	NodeId,
	SimError,
	Step,
	ValueNode,
} from "./types";
import { canonicalKey, nodeTypeName } from "./values";

export interface ExecuteResult {
	steps: Step[];
	initial: MachineState;
	initialNodes: ReadonlyMap<NodeId, ValueNode>;
	result: NodeId | null;
	error?: SimError;
	maxStack: number;
	proto: number;
}

function fail(type: ErrorType, message: string): never {
	throw new PickleFailure(type, message);
}

interface FrameRange {
	start: number;
	size: number;
}

function truthy(node: ValueNode): boolean {
	switch (node.kind) {
		case "none":
			return false;
		case "bool":
			return node.value;
		case "int":
			return node.value !== 0n;
		case "float":
			return node.value !== 0;
		case "str":
			return node.value.length > 0;
		case "bytes":
		case "bytearray":
			return node.value.length > 0;
		case "list":
		case "tuple":
		case "set":
			return node.items.length > 0;
		case "dict":
			return node.entries.length > 0;
		default:
			return true;
	}
}

class Machine {
	private readonly instructions: Instruction[];
	private readonly frames: FrameRange[] = [];
	private readonly nodes: Map<NodeId, ValueNode> = new Map();
	private nextId = 1;
	private stack: NodeId[] = [];
	private metastack: NodeId[][] = [];
	private readonly memo: Map<number, NodeId> = new Map();
	private proto = 0;
	private readonly steps: Step[] = [];
	private result: NodeId | null = null;
	private error: SimError | undefined;
	private maxStack = 0;
	private explicitNote: string | null = null;
	private readonly touched: NodeId[] = [];

	constructor(instructions: Instruction[]) {
		this.instructions = instructions;
		// 帧区间只由 FRAME 指令决定，预计算一次，避免每步回溯
		for (const instr of instructions) {
			if (instr.name === "FRAME" && instr.arg.kind === "uint") {
				this.frames.push({ start: instr.end, size: instr.arg.value });
			}
		}
	}

	private frameInfo(frameIndex: number, pos: number): FrameInfo | null {
		if (frameIndex < 0) return null;
		const range = this.frames[frameIndex];
		if (!range) return null;
		const used = Math.max(
			0,
			Math.min(pos, range.start + range.size) - range.start,
		);
		return { index: frameIndex, start: range.start, size: range.size, used };
	}

	private memoArray(): Array<NodeId | null> {
		const keys = [...this.memo.keys()].sort((a, b) => a - b);
		if (keys.length === 0) return [];
		const maxIndex = Math.min(keys[keys.length - 1], 511);
		const memo: Array<NodeId | null> = [];
		for (let i = 0; i <= maxIndex; i++) memo.push(this.memo.get(i) ?? null);
		return memo;
	}

	private snapshot(frameIndex: number, pos: number): MachineState {
		return {
			stack: [...this.stack],
			metastack: this.metastack.map((frame) => [...frame]),
			memo: this.memoArray(),
			proto: this.proto,
			frame: this.frameInfo(frameIndex, pos),
			pos,
		};
	}

	private create(node: ValueNode): NodeId {
		const id = this.nextId++;
		this.nodes.set(id, { ...node, id } as ValueNode);
		this.touched.push(id);
		return id;
	}

	private replace(id: NodeId, node: ValueNode): void {
		this.nodes.set(id, { ...node, id } as ValueNode);
		this.touched.push(id);
	}

	private push(id: NodeId): void {
		this.stack.push(id);
		if (this.stack.length > this.maxStack) this.maxStack = this.stack.length;
	}

	private peek(depth = 1): NodeId {
		const index = this.stack.length - depth;
		if (index < 0) fail("UnpicklingError", "unpickling stack underflow");
		return this.stack[index];
	}

	private pop(): NodeId {
		const id = this.stack.pop();
		if (id === undefined) fail("UnpicklingError", "unpickling stack underflow");
		return id;
	}

	private node(id: NodeId): ValueNode {
		const node = this.nodes.get(id);
		if (!node) fail("UnpicklingError", "internal: missing node");
		return node;
	}

	private typeOf(id: NodeId): string {
		return nodeTypeName(this.node(id));
	}

	private popMark(): NodeId[] {
		const items = this.stack;
		const restored = this.metastack.pop();
		if (!restored) fail("UnpicklingError", "could not find MARK");
		this.stack = restored;
		return items;
	}

	private pushNone(): void {
		this.push(this.create({ id: 0, kind: "none" }));
	}

	private pushBool(value: boolean): void {
		this.push(this.create({ id: 0, kind: "bool", value }));
	}

	private pushInt(value: bigint): void {
		this.push(this.create({ id: 0, kind: "int", value }));
	}

	private pushStr(value: string): void {
		this.push(this.create({ id: 0, kind: "str", value }));
	}

	private pushFloat(value: number): void {
		this.push(this.create({ id: 0, kind: "float", value }));
	}

	private pushBytes(value: Uint8Array): void {
		this.push(this.create({ id: 0, kind: "bytes", value }));
	}

	private pushTuple(items: NodeId[]): void {
		this.push(this.create({ id: 0, kind: "tuple", items }));
	}

	private pushList(items: NodeId[]): void {
		this.push(this.create({ id: 0, kind: "list", items }));
	}

	private pushDict(entries: Array<[NodeId, NodeId]>): void {
		this.push(this.create({ id: 0, kind: "dict", entries }));
	}

	private pushGlobal(module: string, name: string): void {
		this.push(this.create({ id: 0, kind: "global", module, name }));
	}

	private instantiate(
		clsId: NodeId,
		argsId: NodeId | undefined,
		via: "new" | "newobj_ex" | "init",
		kwargsId?: NodeId,
	): NodeId {
		const cls = this.node(clsId);
		if (cls.kind !== "global") {
			fail("TypeError", `'${nodeTypeName(cls)}' object is not callable`);
		}
		if (argsId !== undefined) {
			const argsNode = this.node(argsId);
			if (argsNode.kind !== "tuple") {
				fail(
					"TypeError",
					`argument after * must be an iterable, not ${nodeTypeName(argsNode)}`,
				);
			}
		}
		return this.create({
			id: 0,
			kind: "object",
			cls: clsId,
			args: argsId,
			kwargs: kwargsId,
			via,
		});
	}

	private setDictEntry(
		entries: Array<[NodeId, NodeId]>,
		key: NodeId,
		value: NodeId,
	): Array<[NodeId, NodeId]> {
		const keyHash = canonicalKey(this.nodes, key);
		if (keyHash === null)
			fail("TypeError", `unhashable type: '${this.typeOf(key)}'`);
		const next: Array<[NodeId, NodeId]> = [];
		let replaced = false;
		for (const [existingKey, existingValue] of entries) {
			const existingHash = canonicalKey(this.nodes, existingKey);
			if (existingHash === keyHash) {
				next.push([existingKey, value]);
				replaced = true;
			} else {
				next.push([existingKey, existingValue]);
			}
		}
		if (!replaced) next.push([key, value]);
		return next;
	}

	private runInstruction(index: number): void {
		const instr = this.instructions[index];
		const arg = instr.arg;
		this.explicitNote = null;

		switch (instr.name) {
			case "MARK":
				this.metastack.push(this.stack);
				this.stack = [];
				this.explicitNote = `栈帧入 metastack（深度 ${this.metastack.length}），开新工作栈`;
				return;
			case "STOP": {
				const value = this.pop();
				this.result = value;
				this.explicitNote = `弹出栈顶作为结果：${this.describe(value)}`;
				return;
			}
			case "POP": {
				const value = this.pop();
				this.explicitNote = `丢弃栈顶 ${this.describe(value)}`;
				return;
			}
			case "POP_MARK":
				this.popMark();
				this.explicitNote = "丢弃当前栈，恢复到上一个 mark 之前的栈";
				return;
			case "DUP": {
				const value = this.peek();
				this.push(value);
				this.explicitNote = `复制栈顶 ${this.describe(value)}（同一个对象引用）`;
				return;
			}
			case "FLOAT":
			case "BINFLOAT":
				if (arg.kind !== "float") return;
				this.pushFloat(arg.value);
				return;
			case "INT":
				if (arg.kind !== "int") return;
				if (arg.pyBool !== undefined) this.pushBool(arg.pyBool);
				else this.pushInt(arg.value);
				return;
			case "BININT":
			case "BININT1":
			case "BININT2":
			case "LONG":
			case "LONG1":
			case "LONG4":
				if (arg.kind !== "int") return;
				this.pushInt(arg.value);
				return;
			case "NONE":
				this.pushNone();
				return;
			case "NEWTRUE":
				this.pushBool(true);
				return;
			case "NEWFALSE":
				this.pushBool(false);
				return;
			case "PERSID":
			case "BINPERSID":
				fail("UnpicklingError", "unsupported persistent id encountered");
				return;
			case "STRING":
			case "BINSTRING":
			case "SHORT_BINSTRING":
			case "UNICODE":
			case "BINUNICODE":
			case "BINUNICODE8":
			case "SHORT_BINUNICODE":
				if (arg.kind !== "line" && arg.kind !== "str") return;
				this.pushStr(arg.value);
				return;
			case "BINBYTES":
			case "SHORT_BINBYTES":
			case "BINBYTES8":
				if (arg.kind !== "bytes") return;
				this.pushBytes(arg.value);
				return;
			case "BYTEARRAY8":
				if (arg.kind !== "bytes") return;
				this.push(this.create({ id: 0, kind: "bytearray", value: arg.value }));
				return;
			case "PROTO":
				if (arg.kind !== "uint") return;
				this.proto = arg.value;
				this.explicitNote = `协议版本设为 ${arg.value}`;
				return;
			case "FRAME":
				if (arg.kind !== "uint") return;
				this.explicitNote = `帧长 ${arg.value} 字节（读取加速用，不改变栈）`;
				return;
			case "EXT1":
			case "EXT2":
			case "EXT4": {
				if (arg.kind !== "extcode") return;
				if (arg.value <= 0) fail("UnpicklingError", "EXT specifies code <= 0");
				fail("ValueError", `unregistered extension code ${arg.value}`);
				return;
			}
			case "GET":
			case "BINGET":
			case "LONG_BINGET": {
				if (arg.kind !== "uint") return;
				const value = this.memo.get(arg.value);
				if (value === undefined) {
					fail("UnpicklingError", `Memo value not found at index ${arg.value}`);
				}
				this.push(value);
				this.explicitNote = `从 memo[${arg.value}] 取出 ${this.describe(value)}`;
				return;
			}
			case "PUT":
			case "BINPUT":
			case "LONG_BINPUT": {
				if (arg.kind !== "uint") return;
				if (instr.name === "PUT" && arg.value < 0)
					fail("ValueError", "negative PUT argument");
				const value = this.peek();
				this.memo.set(arg.value, value);
				this.explicitNote = `memo[${arg.value}] = ${this.describe(value)}`;
				return;
			}
			case "MEMOIZE": {
				const value = this.peek();
				const memoIndex = this.memo.size;
				this.memo.set(memoIndex, value);
				this.explicitNote = `memo[${memoIndex}] = ${this.describe(value)}（MEMOIZE 按 len(memo) 取索引）`;
				return;
			}
			case "GLOBAL": {
				if (arg.kind !== "lines") return;
				this.pushGlobal(arg.value[0], arg.value[1]);
				this.explicitNote = `取出全局对象 ${arg.value[0]}.${arg.value[1]}（真实反序列化会 import 并执行）`;
				return;
			}
			case "STACK_GLOBAL": {
				const name = this.pop();
				const module = this.pop();
				const moduleNode = this.node(module);
				const nameNode = this.node(name);
				if (moduleNode.kind !== "str" || nameNode.kind !== "str") {
					fail("UnpicklingError", "STACK_GLOBAL requires str");
				}
				if (moduleNode.kind !== "str" || nameNode.kind !== "str") return;
				this.pushGlobal(moduleNode.value, nameNode.value);
				this.explicitNote = `从栈上取 ${moduleNode.value}.${nameNode.value}`;
				return;
			}
			case "INST": {
				if (arg.kind !== "lines") return;
				this.pushGlobal(arg.value[0], arg.value[1]);
				const cls = this.pop();
				const args = this.popMark();
				const argsId = this.create({ id: 0, kind: "tuple", items: args });
				this.push(this.instantiate(cls, argsId, "init"));
				this.explicitNote = `INST：调用 ${arg.value[0]}.${arg.value[1]}(*args)（会执行 __init__）`;
				return;
			}
			case "OBJ": {
				const args = this.popMark();
				const cls = args.shift();
				if (cls === undefined) fail("IndexError", "pop from empty list");
				const argsId = this.create({ id: 0, kind: "tuple", items: args });
				this.push(this.instantiate(cls, argsId, "init"));
				this.explicitNote = "OBJ：栈首是类，其余是参数";
				return;
			}
			case "NEWOBJ":
			case "NEWOBJ_EX": {
				let kwargsId: NodeId | undefined;
				if (instr.name === "NEWOBJ_EX") kwargsId = this.pop();
				const argsId = this.pop();
				const cls = this.pop();
				this.push(
					this.instantiate(
						cls,
						argsId,
						instr.name === "NEWOBJ" ? "new" : "newobj_ex",
						kwargsId,
					),
				);
				this.explicitNote = "NEWOBJ：cls.__new__(cls, *args)，不调用 __init__";
				return;
			}
			case "REDUCE": {
				const argsId = this.pop();
				const funcId = this.peek();
				const func = this.node(funcId);
				if (func.kind !== "global" && func.kind !== "call") {
					fail("TypeError", `'${nodeTypeName(func)}' object is not callable`);
				}
				const argsNode = this.node(argsId);
				if (argsNode.kind !== "tuple" && argsNode.kind !== "list") {
					fail(
						"TypeError",
						`argument after * must be an iterable, not ${nodeTypeName(argsNode)}`,
					);
				}
				// 栈顶马上会被替换成调用结果，先把可调用对象复制一份，
				// 否则 call.target 会指向自己（repr 会显示成 <call ...>）
				const targetId = this.create({ ...func, id: 0 } as ValueNode);
				const callId = this.create({
					id: 0,
					kind: "call",
					target: targetId,
					args: argsId,
				});
				this.replace(this.stack[this.stack.length - 1], this.node(callId));
				this.explicitNote = `REDUCE：调用 ${this.describe(funcId)}(...)（模拟执行，不会真的运行）`;
				return;
			}
			case "BUILD": {
				const stateId = this.pop();
				const instId = this.peek();
				const inst = this.node(instId);
				const stateNode = this.node(stateId);
				let state = stateNode;
				let slotState: ValueNode | undefined;
				if (stateNode.kind === "tuple" && stateNode.items.length === 2) {
					state = this.node(stateNode.items[0]);
					slotState = this.node(stateNode.items[1]);
				}
				if (inst.kind !== "object" && inst.kind !== "call") {
					if (truthy(state)) {
						fail(
							"AttributeError",
							`'${nodeTypeName(inst)}' object has no attribute '__dict__'`,
						);
					}
					this.explicitNote = "BUILD：状态为空，什么也不做";
					return;
				}
				if (state.kind !== "dict") {
					if (!truthy(state)) {
						this.explicitNote = "BUILD：状态为空，只保留实例";
						return;
					}
					fail(
						"AttributeError",
						`'${nodeTypeName(state)}' object has no attribute 'items'`,
					);
				}
				this.replace(instId, {
					...inst,
					state: state.id,
					slotState: slotState ? slotState.id : undefined,
				} as ValueNode);
				this.explicitNote = `BUILD：把 state 写进实例（${state.entries.length} 个字段）`;
				return;
			}
			case "APPEND": {
				const valueId = this.pop();
				const listId = this.peek();
				const list = this.node(listId);
				if (list.kind !== "list") {
					fail(
						"AttributeError",
						`'${nodeTypeName(list)}' object has no attribute 'append'`,
					);
				}
				this.replace(listId, {
					...list,
					items: [...list.items, valueId],
				} as ValueNode);
				this.explicitNote = `append ${this.describe(valueId)} 到栈顶列表`;
				return;
			}
			case "APPENDS": {
				const items = this.popMark();
				const listId = this.peek();
				const list = this.node(listId);
				if (list.kind !== "list") {
					fail(
						"AttributeError",
						`'${nodeTypeName(list)}' object has no attribute 'extend'`,
					);
				}
				this.replace(listId, {
					...list,
					items: [...list.items, ...items],
				} as ValueNode);
				this.explicitNote = `extend 栈顶列表：新增 ${items.length} 项`;
				return;
			}
			case "SETITEM": {
				const valueId = this.pop();
				const keyId = this.pop();
				const dictId = this.peek();
				const dict = this.node(dictId);
				if (dict.kind !== "dict") {
					fail(
						"TypeError",
						`'${nodeTypeName(dict)}' object does not support item assignment`,
					);
				}
				this.replace(dictId, {
					...dict,
					entries: this.setDictEntry(dict.entries, keyId, valueId),
				} as ValueNode);
				this.explicitNote = `dict[${this.describe(keyId)}] = ${this.describe(valueId)}`;
				return;
			}
			case "SETITEMS": {
				const items = this.popMark();
				const dictId = this.peek();
				const dict = this.node(dictId);
				if (dict.kind !== "dict") {
					fail(
						"TypeError",
						`'${nodeTypeName(dict)}' object does not support item assignment`,
					);
				}
				if (items.length % 2 !== 0)
					fail("UnpicklingError", "odd number of items for SETITEMS");
				let entries = dict.entries;
				for (let i = 0; i < items.length; i += 2) {
					entries = this.setDictEntry(entries, items[i], items[i + 1]);
				}
				this.replace(dictId, { ...dict, entries } as ValueNode);
				this.explicitNote = `批量写入 ${items.length / 2} 组键值`;
				return;
			}
			case "ADDITEMS": {
				const items = this.popMark();
				const setId = this.peek();
				const setNode = this.node(setId);
				if (setNode.kind !== "set") {
					fail(
						"AttributeError",
						`'${nodeTypeName(setNode)}' object has no attribute 'add'`,
					);
				}
				const next = [...setNode.items];
				for (const itemId of items) {
					const key = canonicalKey(this.nodes, itemId);
					if (key === null)
						fail("TypeError", `unhashable type: '${this.typeOf(itemId)}'`);
					const exists = next.some(
						(existing) => canonicalKey(this.nodes, existing) === key,
					);
					if (!exists) next.push(itemId);
				}
				this.replace(setId, { ...setNode, items: next } as ValueNode);
				this.explicitNote = `set 更新：加入 ${items.length} 项`;
				return;
			}
			case "LIST": {
				const items = this.popMark();
				this.pushList(items);
				return;
			}
			case "EMPTY_LIST":
				this.pushList([]);
				return;
			case "EMPTY_TUPLE":
				this.pushTuple([]);
				return;
			case "EMPTY_DICT":
				this.pushDict([]);
				return;
			case "EMPTY_SET":
				this.push(
					this.create({ id: 0, kind: "set", items: [], frozen: false }),
				);
				return;
			case "TUPLE": {
				const items = this.popMark();
				this.pushTuple(items);
				return;
			}
			case "TUPLE1": {
				const a = this.pop();
				this.pushTuple([a]);
				return;
			}
			case "TUPLE2": {
				const b = this.pop();
				const a = this.pop();
				this.pushTuple([a, b]);
				return;
			}
			case "TUPLE3": {
				const c = this.pop();
				const b = this.pop();
				const a = this.pop();
				this.pushTuple([a, b, c]);
				return;
			}
			case "FROZENSET": {
				const items = this.popMark();
				const unique: NodeId[] = [];
				for (const itemId of items) {
					const key = canonicalKey(this.nodes, itemId);
					if (key === null)
						fail("TypeError", `unhashable type: '${this.typeOf(itemId)}'`);
					const exists = unique.some(
						(existing) => canonicalKey(this.nodes, existing) === key,
					);
					if (!exists) unique.push(itemId);
				}
				this.push(
					this.create({ id: 0, kind: "set", items: unique, frozen: true }),
				);
				return;
			}
			case "DICT": {
				const items = this.popMark();
				if (items.length % 2 !== 0)
					fail("UnpicklingError", "odd number of items for DICT");
				let entries: Array<[NodeId, NodeId]> = [];
				for (let i = 0; i < items.length; i += 2) {
					entries = this.setDictEntry(entries, items[i], items[i + 1]);
				}
				this.pushDict(entries);
				return;
			}
			case "NEXT_BUFFER":
				fail(
					"UnpicklingError",
					"pickle stream refers to out-of-band data but no *buffers* argument was given",
				);
				return;
			case "READONLY_BUFFER":
				this.explicitNote = "把栈顶 buffer 标为只读（本模拟里等同于不变）";
				return;
			default:
				fail("UnpicklingError", `未实现的操作码 ${instr.name}`);
		}
	}

	private describe(id: NodeId): string {
		const node = this.node(id);
		switch (node.kind) {
			case "int":
				return `int ${node.value}`;
			case "str":
				return `str ${node.value.length > 18 ? `${node.value.slice(0, 18)}…` : node.value}`;
			case "bytes":
				return `bytes(${node.value.length})`;
			case "list":
				return `list(${node.items.length})`;
			case "tuple":
				return `tuple(${node.items.length})`;
			case "dict":
				return `dict(${node.entries.length})`;
			case "set":
				return `${node.frozen ? "frozenset" : "set"}(${node.items.length})`;
			case "global":
				return `${node.module}.${node.name}`;
			case "object":
				return "object";
			case "call":
				return "call result";
			default:
				return nodeTypeName(node);
		}
	}

	/** 执行全部指令；遇错停止并保留已完成的步骤。 */
	run(): ExecuteResult {
		const initial: MachineState = this.snapshot(-1, 0);
		const initialNodes: ReadonlyMap<NodeId, ValueNode> = new Map(this.nodes);

		for (let i = 0; i < this.instructions.length; i++) {
			const instr = this.instructions[i];
			const before = this.snapshot(instr.frame, instr.offset);
			this.touched.length = 0;
			let error: SimError | undefined;
			try {
				this.runInstruction(i);
			} catch (err) {
				if (err instanceof PickleFailure) {
					error = { ...err.toSimError(), offset: instr.offset };
				} else {
					throw err;
				}
			}
			const next = this.instructions[i + 1];
			const after = this.snapshot(next ? next.frame : instr.frame, instr.end);
			const step: Step = {
				index: i,
				instruction: instr,
				before,
				after,
				nodes: new Map(this.nodes),
				touched: [...this.touched],
				note: this.explicitNote ?? defaultNote(instr),
			};
			if (error) {
				step.error = error;
				this.error = error;
			}
			this.steps.push(step);
			if (error) break;
			if (instr.name === "STOP") break;
		}

		if (
			!this.error &&
			!this.instructions.some((instr) => instr.name === "STOP")
		) {
			this.error = {
				type: "EOFError",
				message: "Ran out of input",
				offset:
					this.instructions.length > 0
						? this.instructions[this.instructions.length - 1].end
						: 0,
			};
		}

		return {
			steps: this.steps,
			initial,
			initialNodes,
			result: this.result,
			error: this.error,
			maxStack: this.maxStack,
			proto: this.proto,
		};
	}
}

function defaultNote(instr: Instruction): string {
	switch (instr.arg.kind) {
		case "int":
			return `压入 int ${instr.arg.value}`;
		case "float":
			return `压入 float ${instr.arg.value}`;
		case "str":
			return `压入 str（${instr.arg.value.length} 字符）`;
		case "line":
			return `压入 str（${instr.arg.value.length} 字符）`;
		case "bytes":
			return `压入 bytes（${instr.arg.value.length} 字节）`;
		case "uint":
			return `${instr.name} 参数 ${instr.arg.value}`;
		case "lines":
			return `解析 ${instr.arg.value[0]}.${instr.arg.value[1]}`;
		case "extcode":
			return `扩展码 ${instr.arg.value}`;
		default:
			return `${instr.name} 执行完成`;
	}
}

/** 指令 → 栈机步骤。纯函数，不依赖 DOM，可单独在 Node 里跑。 */
export function execute(instructions: Instruction[]): ExecuteResult {
	return new Machine(instructions).run();
}
