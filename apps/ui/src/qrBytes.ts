import qrcode from "qrcode-generator";

/** SVG path of a QR code holding raw bytes (Matrix verification codes are binary; qrcode.react can only encode text). `size` = modules per side. */
export function qrPath(bytes: Uint8Array): { size: number; path: string } {
  const q = qrcode(0, "L"); // smallest version that fits; low correction keeps the modules large on a screen
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  q.addData(s, "Byte"); q.make();
  const n = q.getModuleCount(); let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { if (!q.isDark(y, x)) continue; let w = 1; while (x + w < n && q.isDark(y, x + w)) w++; path += `M${x} ${y}h${w}v1h-${w}z`; x += w - 1; }
  return { size: n, path };
}
