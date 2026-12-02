// The renderer stores photos with a 2560px long edge. Avoid uploading a full
// camera JPEG when the browser can produce a smaller copy at that size.
const longEdge = 2560;
const photoTypes: Record<string, string> = {
  heic: "image/heic",
  heif: "image/heif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
};

export async function prepareUpload(file: File): Promise<Blob> {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type =
    file.type && file.type !== "application/octet-stream"
      ? file.type
      : (photoTypes[ext] ?? "application/octet-stream");
  const original = type === file.type ? file : file.slice(0, file.size, type);
  const heic = /^image\/hei[cf](?:-sequence)?$/.test(type);
  if (!heic && (type !== "image/jpeg" || file.size < 1024 * 1024))
    return original;

  let bitmap: ImageBitmap | undefined;
  let canvas: HTMLCanvasElement | undefined;
  try {
    bitmap = await createImageBitmap(original, {
      imageOrientation: "from-image",
    });
    const scale = Math.min(1, longEdge / Math.max(bitmap.width, bitmap.height));
    if (!heic && scale === 1) return original;
    canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return original;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas!.toBlob(resolve, "image/jpeg", 0.92),
    );
    if (jpeg && (heic || jpeg.size < original.size)) return jpeg;
  } catch {
    // The host can still decode the original when the browser lacks a codec.
  } finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
  return original;
}
