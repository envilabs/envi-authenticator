// Turns pictures into grey points, which is all the QR reader needs.
const LARGEST = 2400;

export function grey(picture: ImageBitmap | HTMLVideoElement) {
  const [w, h] = picture instanceof HTMLVideoElement ? [picture.videoWidth, picture.videoHeight] : [picture.width, picture.height];
  const scale = Math.min(1, LARGEST / Math.max(w, h));
  const canvas = document.createElement("canvas");
  const [width, height] = [(canvas.width = Math.max(1, Math.round(w * scale))), (canvas.height = Math.max(1, Math.round(h * scale)))];
  const draw = canvas.getContext("2d", { willReadFrequently: true })!;
  // See-through pictures would turn black otherwise.
  draw.fillStyle = "#fff";
  draw.fillRect(0, 0, width, height);
  draw.drawImage(picture, 0, 0, width, height);
  const { data } = draw.getImageData(0, 0, width, height);
  const points = new Uint8Array(width * height);
  for (let i = 0; i < points.length; i++) points[i] = (data[i * 4]! * 77 + data[i * 4 + 1]! * 150 + data[i * 4 + 2]! * 29) >> 8;
  return { width, height, picture: points };
}

export const pictureOf = (file: Blob) => createImageBitmap(file).catch(() => { throw "That file isn't an image we can read."; });

/** One picture of a tab, window or screen that the person chooses. The browser asks them, and sharing ends right away. */
export async function screenPicture(): Promise<ImageBitmap | null> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw "This browser can't look at your screen. Paste a picture of the QR code or type the setup key.";
  // An empty problem shows nothing: the person closed the question themselves.
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true }).catch(() => { throw ""; });
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // The first picture can still show the browser's own question.
    await new Promise((done) => setTimeout(done, 400));
    return await createImageBitmap(video);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
