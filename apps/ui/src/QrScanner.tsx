import { useEffect, useRef, useState } from "react";

/** Camera QR scanner (getUserMedia + jsQR, bundled; the decoder is loaded only when the camera opens). Falls back to a message when there is no camera or no permission.
 *  `onCode` gets every code seen (text and bytes) and returns true for the one it wanted. */
export function QrScanner({ onCode, onClose, hint, fallback }: { onCode: (r: { data: string; bytes: number[] }) => boolean; onClose: () => void; hint: string; fallback: string }) {
  const v = useRef<HTMLVideoElement>(null), [msg, setMsg] = useState("Starting the camera…"), [dead, setDead] = useState(false), cb = useRef(onCode); cb.current = onCode;
  useEffect(() => {
    let stop = false, timer = 0, stream: MediaStream | undefined;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        const el = v.current!; el.srcObject = stream; await el.play(); setMsg(hint);
        const jsQR = (await import("jsqr")).default, c = document.createElement("canvas"), x = c.getContext("2d", { willReadFrequently: true })!;
        const tick = () => {
          if (stop) return;
          if (el.videoWidth) {
            const k = Math.min(1, 640 / el.videoWidth); c.width = Math.round(el.videoWidth * k); c.height = Math.round(el.videoHeight * k); x.drawImage(el, 0, 0, c.width, c.height);
            const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
            if (r && cb.current({ data: r.data, bytes: Array.from(r.binaryData) })) return;
          }
          timer = window.setTimeout(tick, 150);
        };
        tick();
      } catch { if (!stop) { setDead(true); setMsg(fallback); } }
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="scanner" id="sync-scanner">{!dead && <video ref={v} playsInline muted />}<p className="sub" id="sync-scan-msg">{msg}</p><div className="btns"><button className="secondary" id="sync-scan-close" onClick={onClose}>Close</button></div></div>;
}
