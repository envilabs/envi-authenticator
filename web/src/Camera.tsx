// Looks for a setup QR code with the camera. Pictures go straight to the reader in this browser and nowhere else.
import { useEffect, useRef, useState } from "react";
import { says } from "../../app/src/api";
import { onCamera, readFrame, type Scan } from "./host";

export function Camera() {
  const [scan, setScan] = useState<Scan | null>(null);
  useEffect(() => {
    onCamera(setScan);
    return () => onCamera(undefined);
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
        return open && latest.current.failed(no ? "The camera isn't allowed. Allow it in your browser's settings, or type the setup key." : "There's no camera here. Choose a picture or type the setup key.");
      }
      if (!open || !video.current) return stream.getTracks().forEach((t) => t.stop());
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});
      while (open) {
        if (video.current?.videoWidth) {
          try {
            const read = await readFrame(video.current);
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
