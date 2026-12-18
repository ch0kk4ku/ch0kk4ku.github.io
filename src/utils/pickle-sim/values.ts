import { pyBytesLiteral } from "./numbers";
import type { NodeId, ValueNode } from "./types";

/** 与 Python 的 type(x).__name__ 对齐，用于错误信息与类型徽章。 */
export function nodeTypeName(node: ValueNode): string {
	switch (node.kind) {
		case "none":
			return "NoneType";
		case "bool":
			return "bool";
		case "int":
			return "int";
		case "float":
			return "float";
		case "str":
			return "str";
		case "bytes":
			return "bytes";
		case "bytearray":
			return "bytearray";
		case "list":
			return "list";
		case "tuple":
			return "tuple";
		case "dict":
			return "dict";
		case "set":
			return node.frozen ? "frozenset" : "set";
		case "global":
			return "function";
		case "call":
			return "object";
		case "object":
			return "object";
	}
}

/** Python 的 repr(float)：>=1e16 或 <1e-4 用指数，指数至少两位。 */
export function pyFloatRepr(value: number): string {
	if (Number.isNaN(value)) return "nan";
	if (value === Number.POSITIVE_INFINITY) return "inf";
	if (value === Number.NEGATIVE_INFINITY) return "-inf";
	const abs = Math.abs(value);
	if (abs !== 0 && (abs >= 1e16 || abs < 1e-4)) {
		let text = value.toExponential();
		text = text.replace(/e([+-])(\d)$/, "e$10$2");
		return text;
	}
	const text = String(value);
	return /[.eE]/.test(text) ? text : `${text}.0`;
}

/** Python 的 repr(str)：优先单引号，控制字符转义，可打印 Unicode 原样保留。 */
export function pyStrRepr(value: string): string {
	const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
	let out = "";
	for (const ch of value) {
		const code = ch.codePointAt(0) ?? 0;
		if (ch === "\\") out += "\\\\";
		else if (ch === quote) out += `\\${quote}`;
		else if (ch === "\n") out += "\\n";
		else if (ch === "\r") out += "\\r";
		else if (ch === "\t") out += "\\t";
		else if (code < 0x20 || code === 0x7f)
			out += `\\x${code.toString(16).padStart(2, "0")}`;
		else if (/\p{Cc}|\p{Cf}|\p{Cs}|\p{Co}|\p{Cn}/u.test(ch)) {
			out +=
				code <= 0xff
					? `\\x${code.toString(16).padStart(2, "0")}`
					: `\\u${code.toString(16).padStart(4, "0")}`;
		} else out += ch;
	}
	return `${quote}${out}${quote}`;
}

const MAX_REPR_DEPTH = 48;

function reprInner(
	nodes: ReadonlyMap<NodeId, ValueNode>,
	id: NodeId,
	seen: Set<NodeId>,
	depth: number,
): string {
	const node = nodes.get(id);
	if (!node) return "<missing>";
	if (depth > MAX_REPR_DEPTH) return "...";

	switch (node.kind) {
		case "none":
			return "None";
		case "bool":
			return node.value ? "True" : "False";
		case "int":
			return node.value.toString();
		case "float":
			return pyFloatRepr(node.value);
		case "str":
			return pyStrRepr(node.value);
		case "bytes":
			return pyBytesLiteral(node.value);
		case "bytearray":
			return `bytearray(${pyBytesLiteral(node.value)})`;
		case "global":
			return `${node.module}.${node.name}`;
		case "list": {
			if (seen.has(id)) return "[...]";
			seen.add(id);
			const body = node.items
				.map((child) => reprInner(nodes, child, seen, depth + 1))
				.join(", ");
			seen.delete(id);
			return `[${body}]`;
		}
		case "tuple": {
			if (seen.has(id)) return "(...)";
			seen.add(id);
			const items = node.items.map((child) =>
				reprInner(nodes, child, seen, depth + 1),
			);
			const body = items.length === 1 ? `${items[0]},` : items.join(", ");
			seen.delete(id);
			return `(${body})`;
		}
		case "set": {
			if (seen.has(id)) return "{...}";
			seen.add(id);
			const body = node.items
				.map((child) => reprInner(nodes, child, seen, depth + 1))
				.join(", ");
			seen.delete(id);
			const inner = node.items.length === 0 ? "set()" : `{${body}}`;
			return node.frozen ? `frozenset(${inner})` : inner;
		}
		case "dict": {
			if (seen.has(id)) return "{...}";
			seen.add(id);
			const body = node.entries
				.map(
					([key, value]) =>
						`${reprInner(nodes, key, seen, depth + 1)}: ${reprInner(nodes, value, seen, depth + 1)}`,
				)
				.join(", ");
			seen.delete(id);
			return `{${body}}`;
		}
		case "call": {
			if (seen.has(id)) return "<call ...>";
			seen.add(id);
			const target = reprInner(nodes, node.target, seen, depth + 1);
			const argsNode = nodes.get(node.args);
			const args =
				argsNode && (argsNode.kind === "tuple" || argsNode.kind === "list")
					? argsNode.items.map((child) =>
							reprInner(nodes, child, seen, depth + 1),
						)
					: [reprInner(nodes, node.args, seen, depth + 1)];
			const kw = node.kwargs ? nodes.get(node.kwargs) : undefined;
			const kws =
				kw && kw.kind === "dict"
					? kw.entries.map(
							([key, value]) =>
								`${reprInner(nodes, key, seen, depth + 1)}=${reprInner(nodes, value, seen, depth + 1)}`,
						)
					: [];
			seen.delete(id);
			return `${target}(${[...args, ...kws].join(", ")})`;
		}
		case "object": {
			if (seen.has(id)) return "<object ...>";
			seen.add(id);
			const cls = reprInner(nodes, node.cls, seen, depth + 1);
			seen.delete(id);
			return `<${cls} object>`;
		}
	}
}

/** 生成与 Python repr 一致的展示文本（环用 [...] 之类标记）。 */
export function reprOf(
	nodes: ReadonlyMap<NodeId, ValueNode>,
	id: NodeId,
): string {
	return reprInner(nodes, id, new Set(), 0);
}

/**
 * 计算可哈希键（模拟 Python dict/set 的相等性）：
 * True/1/1.0 视为同一个键；list/dict/set 不可哈希，返回 null。
 */
export function canonicalKey(
	nodes: ReadonlyMap<NodeId, ValueNode>,
	id: NodeId,
	seen: Set<NodeId> = new Set(),
): string | null {
	const node = nodes.get(id);
	if (!node) return null;
	switch (node.kind) {
		case "none":
			return "none";
		case "bool":
			return `num:${node.value ? 1 : 0}`;
		case "int":
			return `num:${node.value}`;
		case "float": {
			if (Number.isNaN(node.value)) return `nan:${id}`;
			if (Number.isInteger(node.value)) return `num:${BigInt(node.value)}`;
			return `float:${node.value}`;
		}
		case "str":
			return `str:${node.value}`;
		case "bytes":
			return `bytes:${Array.from(node.value).join(",")}`;
		case "tuple": {
			if (seen.has(id)) return null;
			seen.add(id);
			const parts: string[] = [];
			for (const child of node.items) {
				const key = canonicalKey(nodes, child, seen);
				if (key === null) {
					seen.delete(id);
					return null;
				}
				parts.push(key);
			}
			seen.delete(id);
			return `tuple:(${parts.join("|")})`;
		}
		case "set": {
			if (!node.frozen || seen.has(id)) return null;
			seen.add(id);
			const parts: string[] = [];
			for (const child of node.items) {
				const key = canonicalKey(nodes, child, seen);
				if (key === null) {
					seen.delete(id);
					return null;
				}
				parts.push(key);
			}
			seen.delete(id);
			return `frozenset:(${parts.sort().join("|")})`;
		}
		default:
			return null;
	}
}

export type TaggedValue =
	| { t: "none" }
	| { t: "bool"; v: boolean }
	| { t: "int"; v: string }
	| { t: "float"; v: number }
	| { t: "str"; v: string }
	| { t: "bytes"; v: number[] }
	| { t: "bytearray"; v: number[] }
	| { t: "list"; v: TaggedValue[] }
	| { t: "tuple"; v: TaggedValue[] }
	| { t: "dict"; v: Array<[TaggedValue, TaggedValue]> }
	| { t: "set"; v: TaggedValue[] }
	| { t: "frozenset"; v: TaggedValue[] }
	| { t: "global"; module: string; name: string }
	| { t: "object"; cls: TaggedValue; via: string }
	| { t: "call"; target: TaggedValue; args: TaggedValue[] }
	| { t: "cycle" };

/** 无歧义的可比较结构，用于与 Python oracle 做语义对比。 */
export function taggedTree(
	nodes: ReadonlyMap<NodeId, ValueNode>,
	id: NodeId,
	seen: Set<NodeId> = new Set(),
): TaggedValue {
	const node = nodes.get(id);
	if (!node) return { t: "cycle" };
	if (seen.has(id)) return { t: "cycle" };
	switch (node.kind) {
		case "none":
			return { t: "none" };
		case "bool":
			return { t: "bool", v: node.value };
		case "int":
			return { t: "int", v: node.value.toString() };
		case "float":
			return { t: "float", v: node.value };
		case "str":
			return { t: "str", v: node.value };
		case "bytes":
			return { t: "bytes", v: Array.from(node.value) };
		case "bytearray":
			return { t: "bytearray", v: Array.from(node.value) };
		case "global":
			return { t: "global", module: node.module, name: node.name };
		case "object":
			return {
				t: "object",
				cls: taggedTree(nodes, node.cls, seen),
				via: node.via,
			};
		case "call": {
			seen.add(id);
			const argsNode = nodes.get(node.args);
			const args =
				argsNode && (argsNode.kind === "tuple" || argsNode.kind === "list")
					? argsNode.items.map((child) => taggedTree(nodes, child, seen))
					: [taggedTree(nodes, node.args, seen)];
			const tree: TaggedValue = {
				t: "call",
				target: taggedTree(nodes, node.target, seen),
				args,
			};
			seen.delete(id);
			return tree;
		}
		case "list":
		case "tuple":
		case "set": {
			seen.add(id);
			const items = node.items.map((child) => taggedTree(nodes, child, seen));
			seen.delete(id);
			if (node.kind === "set") {
				const sorted = [...items].sort((a, b) => {
					const left = JSON.stringify(a);
					const right = JSON.stringify(b);
					return left < right ? -1 : left > right ? 1 : 0;
				});
				return node.frozen
					? { t: "frozenset", v: sorted }
					: { t: "set", v: sorted };
			}
			return node.kind === "list"
				? { t: "list", v: items }
				: { t: "tuple", v: items };
		}
		case "dict": {
			seen.add(id);
			const pairs = node.entries.map(
				([key, value]) =>
					[taggedTree(nodes, key, seen), taggedTree(nodes, value, seen)] as [
						TaggedValue,
						TaggedValue,
					],
			);
			seen.delete(id);
			return { t: "dict", v: pairs };
		}
	}
}
