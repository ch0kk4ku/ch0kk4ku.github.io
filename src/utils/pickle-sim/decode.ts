import { PickleFailure } from "./errors";
import {
	decodeLong,
	escapeDecode,
	pyBytesLiteral,
	pyFloatLiteral,
	pyIntLiteral,
	rawUnicodeEscapeDecode,
} from "./numbers";
import { OPCODE_BY_CODE } from "./opcodes";
import { ByteReader } from "./reader";
import type { DecodeResult, InstrArg, Instruction, OpcodeMeta } from "./types";

const MAXSIZE: bigint = (1n << 63n) - 1n;

function decodeAscii(data: Uint8Array): string {
	let text = "";
	for (let i = 0; i < data.length; i++) {
		const byte = data[i];
		if (byte >= 0x80) {
			throw new PickleFailure(
				"UnicodeDecodeError",
				`'ascii' codec can't decode byte 0x${byte.toString(16).padStart(2, "0")} in position ${i}: ordinal not in range(128)`,
			);
		}
		text += String.fromCharCode(byte);
	}
	return text;
}

function decodeUtf8(data: Uint8Array): string {
	// 与 str(bytes, 'utf-8', 'surrogatepass') 近似：合法 UTF-8 完全一致，
	// 孤立代理项在 JS 里没有等价表示，用 replacement char 兜底。
	return new TextDecoder("utf-8", { fatal: false }).decode(data);
}

function latin1(data: Uint8Array): string {
	let text = "";
	for (const byte of data) text += String.fromCharCode(byte);
	return text;
}

/** int(text)（十进制），用于 GET/PUT 的 memo 索引 */
function parseDecimalIndex(raw: Uint8Array): number {
	const text = latin1(raw).trim();
	if (!/^[+-]?(?:_?\d)(?:_?\d)*$/.test(text)) {
		throw new PickleFailure(
			"ValueError",
			`invalid literal for int() with base 10: ${pyBytesLiteral(raw)}`,
		);
	}
	const value = BigInt(text.replace(/_/g, ""));
	return Number(value);
}

class ArgCursor {
	readonly reader: ByteReader;
	private readonly opcodeOffset: number;

	constructor(reader: ByteReader) {
		this.reader = reader;
		this.opcodeOffset = reader.streamPos - 1;
	}

	/** read(1)[0]：EOF 时按 CPython C 实现报截断 */
	u8(): number {
		const data = this.reader.read(1);
		if (data.length === 0) {
			throw new PickleFailure(
				"UnpicklingError",
				"pickle data was truncated",
				this.opcodeOffset,
			);
		}
		return data[0];
	}

	private fixed(n: number): Uint8Array {
		const data = this.reader.read(n);
		if (data.length < n) {
			throw new PickleFailure(
				"UnpicklingError",
				"pickle data was truncated",
				this.opcodeOffset,
			);
		}
		return data;
	}

	u16le(): number {
		const d = this.fixed(2);
		return d[0] | (d[1] << 8);
	}

	u32le(): number {
		const d = this.fixed(4);
		return (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
	}

	i32le(): number {
		const d = this.fixed(4);
		return d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24);
	}

	u64le(): bigint {
		const d = this.fixed(8);
		let value = 0n;
		for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(d[i]);
		return value;
	}

	f64be(): number {
		const d = this.fixed(8);
		return new DataView(d.buffer, d.byteOffset, 8).getFloat64(0, false);
	}

	/** 原始数据：Python 的 read(n) 允许短读 */
	data(n: number): Uint8Array {
		return this.reader.read(n);
	}

	readInto(target: Uint8Array): number {
		return this.reader.readInto(target);
	}

	/** readline()（保留换行符） */
	line(): Uint8Array {
		return this.reader.readLine();
	}

	/** readline()[:-1]，与 pickle.py 一致：无论是否有换行都砍掉最后一个字节 */
	chomped(): Uint8Array {
		const data = this.line();
		return data.subarray(0, Math.max(0, data.length - 1));
	}
}

function noneArg(): InstrArg {
	return { kind: "none" };
}

function uintArg(value: number): InstrArg {
	return { kind: "uint", value };
}

function intArg(value: bigint, pyBool?: boolean): InstrArg {
	const arg: InstrArg = { kind: "int", value };
	if (pyBool !== undefined) arg.pyBool = pyBool;
	return arg;
}

/** 解析一条指令的参数（逐个对照 pickle.py 的 load_* 方法） */
function readArg(meta: OpcodeMeta, cur: ArgCursor): InstrArg {
	switch (meta.name) {
		case "PROTO": {
			const proto = cur.u8();
			if (proto > 5) {
				throw new PickleFailure(
					"ValueError",
					`unsupported pickle protocol: ${proto}`,
				);
			}
			return uintArg(proto);
		}
		case "FRAME": {
			const size = cur.u64le();
			if (size > MAXSIZE) {
				throw new PickleFailure(
					"ValueError",
					`frame size > sys.maxsize: ${size}`,
				);
			}
			// 读入整个帧并切换读指针（对应 _Unframer.load_frame）
			cur.reader.loadFrame(Number(size));
			return uintArg(Number(size));
		}
		case "PERSID": {
			const raw = cur.chomped();
			try {
				return { kind: "line", value: decodeAscii(raw) };
			} catch {
				throw new PickleFailure(
					"UnpicklingError",
					"persistent IDs in protocol 0 must be ASCII strings",
				);
			}
		}
		case "INT": {
			const raw = cur.line();
			// INT 用完整行（含换行）比较 I00/I01，int(text, 0) 自己会去掉空白
			const text = latin1(raw);
			if (text === "00\n") return intArg(1n, false);
			if (text === "01\n") return intArg(1n, true);
			return intArg(pyIntLiteral(raw));
		}
		case "BININT":
			return intArg(BigInt(cur.i32le()));
		case "BININT1":
			return intArg(BigInt(cur.u8()));
		case "BININT2":
			return intArg(BigInt(cur.u16le()));
		case "LONG": {
			let raw = cur.chomped();
			if (raw.length > 0 && raw[raw.length - 1] === 0x4c) {
				raw = raw.subarray(0, raw.length - 1);
			}
			return intArg(pyIntLiteral(raw));
		}
		case "LONG1": {
			const n = cur.u8();
			return intArg(decodeLong(cur.data(n)));
		}
		case "LONG4": {
			const n = cur.i32le();
			if (n < 0) {
				throw new PickleFailure(
					"UnpicklingError",
					"LONG pickle has negative byte count",
				);
			}
			return intArg(decodeLong(cur.data(n)));
		}
		case "FLOAT":
			return { kind: "float", value: pyFloatLiteral(cur.chomped()) };
		case "BINFLOAT":
			return { kind: "float", value: cur.f64be() };
		case "STRING": {
			const data = cur.chomped();
			let inner = data;
			if (
				data.length >= 2 &&
				data[0] === data[data.length - 1] &&
				(data[0] === 0x22 || data[0] === 0x27)
			) {
				inner = data.subarray(1, data.length - 1);
			} else {
				throw new PickleFailure(
					"UnpicklingError",
					"the STRING opcode argument must be quoted",
				);
			}
			const decoded = escapeDecode(inner);
			// 默认 encoding="ASCII"、errors="strict"
			let text = "";
			for (let i = 0; i < decoded.length; i++) {
				const byte = decoded[i];
				if (byte >= 0x80) {
					throw new PickleFailure(
						"UnicodeDecodeError",
						`'ascii' codec can't decode byte 0x${byte.toString(16).padStart(2, "0")} in position ${i}: ordinal not in range(128)`,
					);
				}
				text += String.fromCharCode(byte);
			}
			return { kind: "line", value: text };
		}
		case "BINSTRING": {
			const n = cur.i32le();
			if (n < 0) {
				throw new PickleFailure(
					"UnpicklingError",
					"BINSTRING pickle has negative byte count",
				);
			}
			return { kind: "line", value: decodeAscii(cur.data(n)) };
		}
		case "SHORT_BINSTRING": {
			const n = cur.u8();
			return { kind: "line", value: decodeAscii(cur.data(n)) };
		}
		case "UNICODE":
			return { kind: "line", value: rawUnicodeEscapeDecode(cur.chomped()) };
		case "BINUNICODE": {
			const n = cur.u32le();
			if (BigInt(n) > MAXSIZE) {
				throw new PickleFailure(
					"UnpicklingError",
					`BINUNICODE exceeds system's maximum size of ${MAXSIZE} bytes`,
				);
			}
			return { kind: "str", value: decodeUtf8(cur.data(n)) };
		}
		case "BINUNICODE8": {
			const n = cur.u64le();
			if (n > MAXSIZE) {
				throw new PickleFailure(
					"UnpicklingError",
					`BINUNICODE8 exceeds system's maximum size of ${MAXSIZE} bytes`,
				);
			}
			return { kind: "str", value: decodeUtf8(cur.data(Number(n))) };
		}
		case "SHORT_BINUNICODE": {
			const n = cur.u8();
			return { kind: "str", value: decodeUtf8(cur.data(n)) };
		}
		case "BINBYTES": {
			const n = cur.u32le();
			if (BigInt(n) > MAXSIZE) {
				throw new PickleFailure(
					"UnpicklingError",
					`BINBYTES exceeds system's maximum size of ${MAXSIZE} bytes`,
				);
			}
			return { kind: "bytes", value: cur.data(n) };
		}
		case "SHORT_BINBYTES": {
			const n = cur.u8();
			return { kind: "bytes", value: cur.data(n) };
		}
		case "BINBYTES8": {
			const n = cur.u64le();
			if (n > MAXSIZE) {
				throw new PickleFailure(
					"UnpicklingError",
					`BINBYTES8 exceeds system's maximum size of ${MAXSIZE} bytes`,
				);
			}
			return { kind: "bytes", value: cur.data(Number(n)) };
		}
		case "BYTEARRAY8": {
			const n = cur.u64le();
			if (n > MAXSIZE) {
				throw new PickleFailure(
					"UnpicklingError",
					`BYTEARRAY8 exceeds system's maximum size of ${MAXSIZE} bytes`,
				);
			}
			const buf = new Uint8Array(Number(n));
			cur.readInto(buf);
			return { kind: "bytes", value: buf };
		}
		case "GLOBAL": {
			const module = cur.chomped();
			const name = cur.chomped();
			return {
				kind: "lines",
				value: [decodeUtf8(module), decodeUtf8(name)],
			};
		}
		case "INST": {
			const module = cur.chomped();
			const name = cur.chomped();
			return {
				kind: "lines",
				value: [decodeAscii(module), decodeAscii(name)],
			};
		}
		case "GET":
		case "PUT":
			return uintArg(parseDecimalIndex(cur.chomped()));
		case "BINGET":
		case "BINPUT":
			return uintArg(cur.u8());
		case "LONG_BINGET":
		case "LONG_BINPUT":
			return uintArg(cur.u32le());
		case "EXT1":
			return { kind: "extcode", value: cur.u8() };
		case "EXT2":
			return { kind: "extcode", value: cur.u16le() };
		case "EXT4":
			return { kind: "extcode", value: cur.i32le() };
		default:
			return noneArg();
	}
}

function invalidKeyMessage(code: number): string {
	const printable = code >= 0x20 && code < 0x7f;
	if (printable) return `invalid load key, '${String.fromCharCode(code)}'.`;
	return `invalid load key, '\\x${code.toString(16).padStart(2, "0")}'.`;
}

/**
 * 字节 → 指令流。只依赖字节与 opcode 表，不需要栈，
 * 因此可以单独用 pickletools.dis 对照调试。
 */
export function decode(bytes: Uint8Array): DecodeResult {
	const reader = new ByteReader(bytes);
	const instructions: Instruction[] = [];
	let error: DecodeResult["error"];
	let trailing = 0;

	for (;;) {
		const offset = reader.streamPos;
		const frame = reader.frameIndex;
		const codeBytes = reader.read(1);
		if (codeBytes.length === 0) {
			trailing = bytes.length - offset;
			break;
		}
		const code = codeBytes[0];
		const meta = OPCODE_BY_CODE.get(code);
		if (!meta) {
			error = {
				type: "UnpicklingError",
				message: invalidKeyMessage(code),
				offset,
			};
			break;
		}

		try {
			const arg = readArg(meta, new ArgCursor(reader));
			const end = reader.streamPos;
			instructions.push({
				index: instructions.length,
				offset,
				end,
				code,
				name: meta.name,
				arg,
				raw: bytes.subarray(offset, end),
				frame,
			});
			if (meta.name === "STOP") {
				trailing = bytes.length - end;
				break;
			}
		} catch (err) {
			if (err instanceof PickleFailure) {
				error = { ...err.toSimError(), offset: err.offset ?? offset };
				break;
			}
			throw err;
		}
	}

	return { instructions, error, trailing };
}
