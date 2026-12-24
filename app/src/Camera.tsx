// Looks for a setup QR code with the camera. Pictures go straight to the reader on this device and nowhere else.
import { useEffect, useRef, useState } from "react";
import { api, onWeb, type Read, says } from "./api";

type Scan = { done: (read: Read) => void; failed: (problem: string) => void };
let open: ((scan: Scan) => void) | undefined;

/** Opens the camera over the app. An empty problem means the person closed it. */
export const readCamera = () => new Promise<Read>((done, failed) => open!({ done, failed }));

export function Camera() {
  const [scan, setScan] = useState<Scan | null>(null);
  useEffect(() => {
    open = setScan;
    return () => void (open = undefined);
  }, []);
  return scan && <View scan={{ done: (read) => { setScan(null); scan.done(read); }, failed: (problem) => { setScan(null); scan.failed(problem); } }} />;
}

function View({ scan }: { scan: Scan }) {
  const video = useRef<HTMLVideoElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("Point your camera at the QR code");
  const latest = useRef(scan);
  latest.current = scan;

  useEffect(() => {
    let stream: MediaStream | undefined;
    let open = true;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 1280 } } });
      } catch (e) {
        const no = (e as Error).name === "NotAllowedError";
        return open && latest.current.failed(no ? `The camera isn't allowed. Allow it in ${onWeb ? "your browser's" : "your system's privacy"} settings, or type the setup key.` : "There's no camera here. Choose a picture or type the setup key.");
      }
      if (!open || !video.current) return stream.getTracks().forEach((t) => t.stop());
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});
      while (open) {
        if (video.current?.videoWidth) {
          try {
            const read = await api.readFrame(video.current);
            if (read && open) {
              navigator.vibrate?.(40);
              return latest.current.done(read);
            }
          } catch (e) {
            // Such as a code the person already has. Keep looking.
            setNote(says(e));
          }
        }
        await new Promise((done) => setTimeout(done, 180));
      }
    })();
    close.current?.focus();
    const leave = (e: KeyboardEvent) => e.key === "Escape" && latest.current.failed("");
    addEventListener("keydown", leave);
    return () => {
      open = false;
      stream?.getTracks().forEach((t) => t.stop());
      removeEventListener("keydown", leave);
    };
  }, []);

  return (
    <div className="camera" role="dialog" aria-modal="true" aria-label="Scan a QR code">
      <video ref={video} muted playsInline />
      <div className="finder"><i /><i /><i /><i /></div>
      <p role="status">{note}</p>
      <button ref={close} className="button" onClick={() => scan.failed("")}>Cancel</button>
    </div>
  );
}
