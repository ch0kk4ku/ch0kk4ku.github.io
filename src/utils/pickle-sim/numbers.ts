import { PickleFailure } from "./errors";

/**
 * 严格对照 CPython 3.12 pickle.py 的数值文本解析。
 * 参考：Lib/pickle.py 的 load_int / load_long / load_float。
 */

const ASCII_WS: ReadonlySet<number> = new Set([
	0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c,
]);

/** Python 的 repr(bytes)，用于错误信息里还原参数原貌。 */
export function pyBytesLiteral(data: Uint8Array): string {
	let out = "";
	for (const byte of data) {
		if (byte === 0x5c) out += "\\\\";
		else if (byte === 0x27) out += "\\'";
		else if (byte === 0x0a) out += "\\n";
		else if (byte === 0x0d) out += "\\r";
		else if (byte === 0x09) out += "\\t";
		else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
		else out += `\\x${byte.toString(16).padStart(2, "0")}`;
	}
	return `b'${out}'`;
}

function stripAscii(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && ASCII_WS.has(text.charCodeAt(start))) start++;
	while (end > start && ASCII_WS.has(text.charCodeAt(end - 1))) end--;
	return text.slice(start, end);
}

function invalidInt(raw: Uint8Array): PickleFailure {
	return new PickleFailure(
		"ValueError",
		`invalid literal for int() with base 0: ${pyBytesLiteral(raw)}`,
	);
}

/**
 * 模拟 int(text, 0)：
 * - 允许正负号、0x/0o/0b 前缀、数字间单个下划线
 * - Python 3 不允许 0123 这种带前导零的十进制
 */
export function pyIntLiteral(raw: Uint8Array): bigint {
	const text = stripAscii(String.fromCharCode(...raw));
	if (text.length === 0) throw invalidInt(raw);

	let sign = 1n;
	let body = text;
	if (body[0] === "+" || body[0] === "-") {
		if (body[0] === "-") sign = -1n;
		body = body.slice(1);
	}

	let base = 10;
	let digits = body;
	if (/^0[xX]/.test(body)) {
		base = 16;
		digits = body.slice(2);
	} else if (/^0[oO]/.test(body)) {
		base = 8;
		digits = body.slice(2);
	} else if (/^0[bB]/.test(body)) {
		base = 2;
		digits = body.slice(2);
	} else if (body.length > 1 && body[0] === "0") {
		// int('0123', 0) 在 Python 3 抛 ValueError
		throw invalidInt(raw);
	}

	if (digits.length === 0) throw invalidInt(raw);
	// 下划线只能夹在两个数字之间
	if (digits.startsWith("_") || digits.endsWith("_") || digits.includes("__")) {
		throw invalidInt(raw);
	}

	const pattern =
		base === 16
			? /^[0-9a-fA-F](?:_?[0-9a-fA-F])*$/
			: base === 8
				? /^[0-7](?:_?[0-7])*$/
				: base === 2
					? /^[01](?:_?[01])*$/
					: /^[0-9](?:_?[0-9])*$/;
	if (!pattern.test(digits)) throw invalidInt(raw);

	const clean = digits.replace(/_/g, "");
	let value = 0n;
	for (const ch of clean) {
		const digit = BigInt(Number.parseInt(ch, base));
		value = value * BigInt(base) + digit;
	}
	const result = sign * value;
	if (result === 0n) return 0n;
	return result;
}

/**
 * 模拟 float(bytes/str)：允许首尾空白、inf/infinity/nan、数字下划线。
 */
export function pyFloatLiteral(raw: Uint8Array): number {
	const text = stripAscii(String.fromCharCode(...raw));
	const lower = text.toLowerCase();
	if (
		lower === "inf" ||
		lower === "+inf" ||
		lower === "infinity" ||
		lower === "+infinity"
	) {
		return Number.POSITIVE_INFINITY;
	}
	if (lower === "-inf" || lower === "-infinity")
		return Number.NEGATIVE_INFINITY;
	if (lower === "nan" || lower === "+nan" || lower === "-nan")
		return Number.NaN;

	const normalized = text.replace(/_/g, "");
	if (
		!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized) ||
		/^[+-]?$/.test(normalized)
	) {
		throw new PickleFailure(
			"ValueError",
			`could not convert string to float: ${pyBytesLiteral(raw)}`,
		);
	}
	return Number.parseFloat(normalized);
}

/** CPython pickle.py decode_long：小端二进制补码，空串为 0。 */
export function decodeLong(data: Uint8Array): bigint {
	if (data.length === 0) return 0n;
	let value = 0n;
	for (let i = data.length - 1; i >= 0; i--) {
		value = (value << 8n) | BigInt(data[i]);
	}
	const negative = (data[data.length - 1] & 0x80) !== 0;
	if (negative) {
		value -= 1n << BigInt(8 * data.length);
	}
	return value;
}

/**
 * codecs.escape_decode 的最小实现，覆盖 pickle.py 的 STRING 参数：
 * \\\\ \\' \\" \\n \\r \\t \\xNN \\NNN(八进制) 以及其余反斜杠原样保留。
 */
export function escapeDecode(data: Uint8Array): Uint8Array {
	const out: number[] = [];
	for (let i = 0; i < data.length; i++) {
		const byte = data[i];
		if (byte !== 0x5c) {
			out.push(byte);
			continue;
		}
		const next = data[i + 1];
		if (next === undefined) {
			out.push(0x5c);
			break;
		}
		const ch = String.fromCharCode(next);
		const simple: Record<string, number> = {
			"\\": 0x5c,
			"'": 0x27,
			'"': 0x22,
			n: 0x0a,
			r: 0x0d,
			t: 0x09,
			b: 0x08,
			f: 0x0c,
			v: 0x0b,
			a: 0x07,
		};
		if (ch in simple) {
			out.push(simple[ch]);
			i += 1;
			continue;
		}
		if (ch === "x") {
			const hex = String.fromCharCode(data[i + 2] ?? 0, data[i + 3] ?? 0);
			if (/^[0-9a-fA-F]{2}$/.test(hex)) {
				out.push(Number.parseInt(hex, 16));
				i += 3;
				continue;
			}
			throw new PickleFailure(
				"ValueError",
				"invalid \\x escape in bytes literal",
			);
		}
		if (/[0-7]/.test(ch)) {
			let digits = ch;
			let consumed = 1;
			while (
				consumed < 3 &&
				/[0-7]/.test(String.fromCharCode(data[i + 1 + consumed] ?? 0))
			) {
				digits += String.fromCharCode(data[i + 1 + consumed]);
				consumed++;
			}
			out.push(Number.parseInt(digits, 8) & 0xff);
			i += consumed;
			continue;
		}
		// 未知转义：Python 保留反斜杠和字符
		out.push(0x5c, next);
		i += 1;
	}
	return new Uint8Array(out);
}

/**
 * str.decode('raw-unicode-escape')：
 * 识别 \\uXXXX、\\UXXXXXXXX 与 \\\\，其余反斜杠原样保留。
 */
export function rawUnicodeEscapeDecode(data: Uint8Array): string {
	// raw-unicode-escape 本质是 latin-1 字节转码，再处理 \u 转义
	let text = "";
	for (const byte of data) text += String.fromCharCode(byte);

	return text.replace(
		/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|u\{[0-9a-fA-F]+\})/g,
		(_match, body: string) => {
			if (body.startsWith("u{")) {
				const code = Number.parseInt(body.slice(2, -1), 16);
				return Number.isFinite(code) ? String.fromCodePoint(code) : "";
			}
			const code = Number.parseInt(body.slice(1), 16);
			return String.fromCodePoint(code);
		},
	);
}
