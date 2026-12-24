// Pictures from files and from the screen.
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
