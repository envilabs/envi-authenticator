// Turns pictures into grey points, which is all the QR reader needs.
const LARGEST = 2400;

export type Points = { width: number; height: number; picture: Uint8Array<ArrayBuffer> };

export function grey(picture: ImageBitmap | HTMLVideoElement): Points {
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
