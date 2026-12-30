/** Opens password-protected .docx/.xlsx/.pptx files (ECMA-376 agile encryption, Office 2010 and later) with WebCrypto. */

/** The named streams of an OLE container, which is what Office wraps an encrypted file in. */
function oleStreams(b: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Map<string, Uint8Array>();
  if (b.length < 512 || v.getUint32(0) !== 0xd0cf11e0) return out;
  const SEC = 1 << v.getUint16(30, true);
  const at = (s: number) => (s + 1) * SEC;
  const END = 0xfffffffa;
  const limit = Math.ceil(b.length / SEC);
  // which sectors hold the allocation table
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(v.getUint32(76 + i * 4, true));
  for (let s = v.getUint32(68, true), n = 0; s < END && n < limit; n++) {
    for (let i = 0; i < SEC / 4 - 1; i++) fatSectors.push(v.getUint32(at(s) + i * 4, true));
    s = v.getUint32(at(s) + SEC - 4, true);
  }
  const fat: number[] = [];
  for (const s of fatSectors) if (s < END) for (let i = 0; i < SEC / 4; i++) fat.push(v.getUint32(at(s) + i * 4, true));
  const chain = (start: number, table: number[], size: number, src: Uint8Array, offset: (s: number) => number) => {
    const parts: number[] = [];
    for (let s = start; s < END && parts.length <= limit * 8; s = table[s] ?? 0xffffffff) parts.push(s);
    const r = new Uint8Array(parts.length * size);
    parts.forEach((s, i) => r.set(src.subarray(offset(s), offset(s) + size), i * size));
    return r;
  };
  const read = (start: number) => chain(start, fat, SEC, b, at);
  const dir = read(v.getUint32(48, true));
  const dv = new DataView(dir.buffer);
  const miniFatBytes = read(v.getUint32(60, true));
  const mf = new DataView(miniFatBytes.buffer);
  const miniFat = Array.from({ length: miniFatBytes.length / 4 }, (_, i) => mf.getUint32(i * 4, true));
  const mini = read(dv.getUint32(116, true)); // the root entry owns the small streams
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    if (dir[o + 66] !== 2) continue;
    const name = new TextDecoder("utf-16le").decode(dir.subarray(o, o + Math.max(0, dv.getUint16(o + 64, true) - 2)));
    const start = dv.getUint32(o + 116, true);
    const size = dv.getUint32(o + 120, true);
    out.set(name, (size < 4096 ? chain(start, miniFat, 64, mini, (s) => s * 64) : read(start)).subarray(0, size));
  }
  return out;
}

export const isLocked = (b: Uint8Array) => b[0] === 0xd0 && b[1] === 0xcf && oleStreams(b).has("EncryptedPackage");

const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const join = (...a: Uint8Array[]) => {
  const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) {
    r.set(x, o);
    o += x.length;
  }
  return r;
};
const le32 = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);

/** The decrypted file; "password" when it is wrong, "method" when the file uses an older kind of encryption. */
export async function unlockOffice(bytes: Uint8Array, password: string): Promise<Uint8Array | "password" | "method"> {
  const streams = oleStreams(bytes);
  const info = streams.get("EncryptionInfo");
  const pack = streams.get("EncryptedPackage");
  if (!info || !pack || info[0] !== 4 || info[2] !== 4) return "method";
  const xml = new TextDecoder().decode(info.subarray(8));
  const tag = (name: string) => {
    const t = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>`).exec(xml)?.[0] ?? "";
    return (a: string) => new RegExp(`\\b${a}="([^"]*)"`).exec(t)?.[1] ?? "";
  };
  const data = tag("keyData");
  const key = tag("encryptedKey");
  const algo = (h: string) => h.replace(/^SHA-?(\d+)$/, "SHA-$1");
  if (data("cipherChaining") !== "ChainingModeCBC" || key("cipherChaining") !== "ChainingModeCBC" || data("cipherAlgorithm") !== "AES") return "method";

  const hash = async (h: string, ...a: Uint8Array[]) => new Uint8Array(await crypto.subtle.digest(algo(h), join(...a) as BufferSource));
  const fit = (b: Uint8Array, n: number) => (b.length >= n ? b.slice(0, n) : join(b, new Uint8Array(n - b.length).fill(0x36)));
  /** AES-CBC without padding: WebCrypto insists on padding, so add a last block that decrypts to valid padding. */
  const aes = async (raw: Uint8Array, iv: Uint8Array, text: Uint8Array) => {
    const k = await crypto.subtle.importKey("raw", raw as BufferSource, "AES-CBC", false, ["encrypt", "decrypt"]);
    const last = text.slice(-16);
    const pad = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: last as BufferSource }, k, new Uint8Array(0))).slice(0, 16);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv as BufferSource }, k, join(text, pad) as BufferSource));
  };

  const H = key("hashAlgorithm");
  const salt = unb64(key("saltValue"));
  const pw = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) new DataView(pw.buffer).setUint16(i * 2, password.charCodeAt(i), true);
  let h = await hash(H, salt, pw);
  const spins = Math.min(10_000_000, +key("spinCount"));
  for (let i = 0; i < spins; i++) h = await hash(H, le32(i), h);
  const bits = +key("keyBits") / 8;
  const open = async (block: number[], value: string) => aes(fit(await hash(H, h, new Uint8Array(block)), bits), fit(salt, 16), unb64(key(value)));
  const input = await open([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79], "encryptedVerifierHashInput");
  const want = await open([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e], "encryptedVerifierHashValue");
  const got = await hash(H, input.slice(0, +key("saltSize")));
  if (got.some((x, i) => x !== want[i])) return "password";

  const secret = (await open([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6], "encryptedKeyValue")).slice(0, +data("keyBits") / 8);
  const dataSalt = unb64(data("saltValue"));
  const size = new DataView(pack.buffer, pack.byteOffset).getUint32(0, true);
  const parts: Uint8Array[] = [];
  for (let o = 8, i = 0; o < pack.length; o += 4096, i++) {
    const block = pack.slice(o, o + 4096);
    const iv = fit(await hash(data("hashAlgorithm"), dataSalt, le32(i)), 16);
    parts.push(await aes(secret, iv, block.slice(0, block.length - (block.length % 16))));
  }
  return join(...parts).slice(0, size);
}
