// A very small D-Bus service connection: own one name on the session bus and answer method calls on it. Electron has no D-Bus API and the
// npm clients are unmaintained or native; the GNOME search provider (search-provider.ts) needs only this much of the protocol.
// Little-endian out, both byte orders in. Types: y b i u s o g v a ( ) {. File descriptors are not negotiated, so none can arrive.
import net from "node:net";

/** The value of a `v`: its signature and the value. */
export interface Variant { sig: string; value: unknown }
export const variant = (sig: string, value: unknown): Variant => ({ sig, value });

const ALIGN: Record<string, number> = { y: 1, g: 1, v: 1, b: 4, i: 4, u: 4, s: 4, o: 4, a: 4, "(": 8, "{": 8 };
const alignOf = (t: string) => { const a = ALIGN[t[0]!]; if (!a) throw new Error("unsupported D-Bus type " + t); return a; };

/** Splits a signature into its complete types: "sa{sv}u" -> ["s", "a{sv}", "u"]. */
export function splitSignature(sig: string): string[] {
  const end = (i: number): number => {
    const c = sig[i];
    if (c === undefined) throw new Error("bad D-Bus signature " + sig);
    if (c === "a") return end(i + 1);
    if (c !== "(" && c !== "{") return i + 1;
    const close = c === "(" ? ")" : "}";
    for (i++; sig[i] !== close;) i = end(i);
    return i + 1;
  };
  const out: string[] = [];
  for (let i = 0; i < sig.length;) { const e = end(i); out.push(sig.slice(i, e)); i = e; }
  return out;
}

/** Marshals values. The result must start at a multiple of 8 in the message (header and body both do). */
export function marshal(sig: string, values: unknown[]): Buffer {
  const parts: Buffer[] = []; let len = 0;
  const push = (b: Buffer) => { parts.push(b); len += b.length; };
  const pad = (n: number) => { const r = len % n; if (r) push(Buffer.alloc(n - r)); };
  const u32 = (v: number) => { pad(4); const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); push(b); };
  const put = (t: string, v: any): void => {
    switch (t[0]) {
      case "y": push(Buffer.from([v])); return;
      case "b": u32(v ? 1 : 0); return;
      case "i": case "u": u32(v); return;
      case "s": case "o": { const b = Buffer.from(String(v).replace(/\0/g, ""), "utf8"); u32(b.length); push(b); push(Buffer.alloc(1)); return; }
      case "g": { const b = Buffer.from(String(v), "ascii"); push(Buffer.from([b.length])); push(b); push(Buffer.alloc(1)); return; }
      case "v": put("g", v.sig); put(v.sig, v.value); return;
      case "a": {
        const el = t.slice(1); u32(0); const at = parts.length - 1; pad(alignOf(el)); const start = len;
        if (el === "y") push(Buffer.from(v)); else for (const x of v) put(el, x);
        parts[at]!.writeUInt32LE(len - start); return; // the length excludes the padding before the first element
      }
      case "(": case "{": pad(8); splitSignature(t.slice(1, -1)).forEach((x, i) => put(x, v[i])); return;
      default: throw new Error("unsupported D-Bus type " + t);
    }
  };
  splitSignature(sig).forEach((t, i) => put(t, values[i]));
  return Buffer.concat(parts);
}

export function unmarshal(sig: string, buf: Buffer, le = true): unknown[] {
  let p = 0;
  const pad = (n: number) => { p = Math.ceil(p / n) * n; };
  const need = (n: number) => { if (p + n > buf.length) throw new Error("truncated D-Bus message"); };
  const u32 = () => { pad(4); need(4); const v = le ? buf.readUInt32LE(p) : buf.readUInt32BE(p); p += 4; return v; };
  const text = (n: number) => { need(n + 1); const s = buf.toString("utf8", p, p + n); p += n + 1; return s; };
  const get = (t: string): unknown => {
    switch (t[0]) {
      case "y": need(1); return buf[p++];
      case "b": return u32() !== 0;
      case "i": return u32() | 0;
      case "u": return u32();
      case "s": case "o": return text(u32());
      case "g": need(1); return text(buf[p++]!);
      case "v": { const s = get("g") as string; return variant(s, get(s)); }
      case "a": { const n = u32(), el = t.slice(1); pad(alignOf(el)); need(n); const end = p + n, out: unknown[] = []; while (p < end) out.push(get(el)); return out; }
      case "(": case "{": pad(8); return splitSignature(t.slice(1, -1)).map(get);
      default: throw new Error("unsupported D-Bus type " + t);
    }
  };
  return splitSignature(sig).map(get);
}

const CALL = 1, RETURN = 2, ERROR = 3, NO_REPLY = 1;
const F = { path: 1, iface: 2, member: 3, error: 4, replyTo: 5, dest: 6, sender: 7, sig: 8 } as const;
const FIELD_SIG: Record<number, string> = { 1: "o", 2: "s", 3: "s", 4: "s", 5: "u", 6: "s", 7: "s", 8: "g" };
interface Message { type: number; flags: number; serial: number; fields: Record<number, any>; body: Buffer; le: boolean }

function encodeMessage(type: number, serial: number, fields: Record<number, unknown>, sig: string, values: unknown[]): Buffer {
  const body = marshal(sig, values), f = sig ? { ...fields, [F.sig]: sig } : fields;
  const head = marshal("yyyyuua(yv)", [0x6c, type, 0, 1, body.length, serial, Object.entries(f).map(([k, v]) => [Number(k), variant(FIELD_SIG[Number(k)]!, v)])]);
  return Buffer.concat([head, Buffer.alloc((8 - (head.length % 8)) % 8), body]);
}
/** One message from the front of `buf`, and how many bytes it took; undefined = not complete yet. */
function decodeMessage(buf: Buffer): { msg: Message; size: number } | undefined {
  if (buf.length < 16) return undefined;
  const le = buf[0] === 0x6c, u = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const headEnd = 16 + u(12), bodyAt = Math.ceil(headEnd / 8) * 8, size = bodyAt + u(4);
  if (size > 128 * 1024 * 1024) throw new Error("D-Bus message too large");
  if (buf.length < size) return undefined;
  const [, type, flags, , , serial, list] = unmarshal("yyyyuua(yv)", buf.subarray(0, headEnd), le) as [number, number, number, number, number, number, [number, Variant][]];
  return { size, msg: { type, flags, serial, fields: Object.fromEntries(list.map(([k, v]) => [k, v.value])), body: buf.subarray(bodyAt, size), le } };
}

/** The socket of the session bus, or undefined when there is none we can reach. Node takes an abstract socket as "\0name". */
export function sessionBusPath(env: Record<string, string | undefined>): string | undefined {
  for (const a of (env.DBUS_SESSION_BUS_ADDRESS ?? "").split(";")) {
    if (!a.startsWith("unix:")) continue;
    const kv = Object.fromEntries(a.slice(5).split(",").map((x) => { const i = x.indexOf("="); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
    if (kv.path) return kv.path;
    if (kv.abstract) return "\0" + kv.abstract;
  }
  return env.XDG_RUNTIME_DIR ? env.XDG_RUNTIME_DIR + "/bus" : undefined;
}

export interface Method { in: string; out: string; run(...args: any[]): unknown[] | Promise<unknown[]> }
export interface Service { name: string; path: string; iface: string; methods: Record<string, Method> }

/** Connects, takes the name and answers calls. Rejects when there is no bus or another process has the name already. */
export function serveOnBus(socketPath: string, service: Service, uid = process.getuid?.() ?? 0): Promise<{ close(): void }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    let serial = 0, buf: Buffer = Buffer.alloc(0), authed = false;
    const send = (type: number, fields: Record<number, unknown>, sig = "", values: unknown[] = []) => { const b = encodeMessage(type, ++serial, fields, sig, values); if (!sock.destroyed) sock.write(b); return serial; };
    const bus = (member: string, sig = "", values: unknown[] = []) => send(CALL, { [F.path]: "/org/freedesktop/DBus", [F.iface]: "org.freedesktop.DBus", [F.member]: member, [F.dest]: "org.freedesktop.DBus" }, sig, values);
    const fail = (e: Error) => { reject(e); sock.destroy(); };
    let nameCall = 0;
    const timer = setTimeout(() => fail(new Error("the session bus did not answer")), 10_000);
    sock.on("error", fail);
    sock.on("close", () => { clearTimeout(timer); reject(new Error("the session bus closed the connection")); });
    sock.on("connect", () => sock.write(`\0AUTH EXTERNAL ${Buffer.from(String(uid)).toString("hex")}\r\n`));

    const answer = async (m: Message) => {
      const to = { [F.replyTo]: m.serial, ...(m.fields[F.sender] ? { [F.dest]: m.fields[F.sender] } : {}) }, quiet = (m.flags & NO_REPLY) !== 0;
      const refuse = (name: string, text: string) => { if (!quiet) send(ERROR, { ...to, [F.error]: "org.freedesktop.DBus.Error." + name }, "s", [text]); };
      const iface = m.fields[F.iface], member = String(m.fields[F.member]);
      if (iface === "org.freedesktop.DBus.Peer" && member === "Ping") { if (!quiet) send(RETURN, to); return; }
      const method = m.fields[F.path] === service.path && (iface === undefined || iface === service.iface) && Object.hasOwn(service.methods, member) ? service.methods[member] : undefined;
      if (!method) return refuse("UnknownMethod", "No such method");
      if ((m.fields[F.sig] ?? "") !== method.in) return refuse("InvalidArgs", `Expected (${method.in})`);
      try { const r = await method.run(...unmarshal(method.in, m.body, m.le)); if (!quiet) send(RETURN, to, method.out, r); }
      catch (e) { console.warn(`[unimsg] D-Bus ${member} failed:`, (e as Error).message); refuse("Failed", "Internal error"); }
    };
    const onMessage = (m: Message) => {
      if (m.type === CALL) return void answer(m);
      if (!nameCall || m.fields[F.replyTo] !== nameCall || (m.type !== RETURN && m.type !== ERROR)) return;
      if (m.type === ERROR) return fail(new Error(String(m.fields[F.error])));
      if (unmarshal("u", m.body, m.le)[0] !== 1) return fail(new Error(service.name + " is taken by another process"));
      clearTimeout(timer); resolve({ close: () => sock.destroy() });
    };
    sock.on("data", (d: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      try {
        if (!authed) {
          const i = buf.indexOf("\r\n"); if (i < 0) return;
          if (!buf.toString("latin1", 0, i).startsWith("OK ")) throw new Error("the session bus refused the login");
          buf = buf.subarray(i + 2); authed = true; sock.write("BEGIN\r\n");
          bus("Hello"); nameCall = bus("RequestName", "su", [service.name, 4]); // 4 = do not queue behind another owner
        }
        for (let r; (r = decodeMessage(buf));) { buf = buf.subarray(r.size); onMessage(r.msg); }
      } catch (e) { fail(e as Error); }
    });
  });
}
