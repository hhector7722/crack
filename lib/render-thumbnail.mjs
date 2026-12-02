import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// The caller signs a private Storage object after checking item access.
export async function renderThumbnail(signedUrl) {
  const { default: binary } = await import("ffmpeg-static");
  if (!binary) throw new Error("FFmpeg no disponible");
  const { stdout } = await run(binary, [
    "-nostdin", "-v", "error", "-protocol_whitelist", "https,tls,tcp",
    "-format_whitelist", "mov,matroska,webm,avi,mpegts,mpeg,ogg,asf,flv,png_pipe,jpeg_pipe,webp_pipe,gif,tiff_pipe,bmp_pipe,avif",
    "-threads", "1", "-i", signedUrl, "-map", "0:v:0", "-frames:v", "1",
    "-an", "-vf", "scale=160:160:force_original_aspect_ratio=increase,crop=160:160,setsar=1",
    "-threads", "1", "-c:v", "libwebp", "-quality", "55", "-f", "image2pipe", "-",
  ], { encoding: "buffer", timeout: 30000, maxBuffer: 1024 * 1024 });
  if (stdout.toString("ascii", 8, 12) !== "WEBP") throw new Error("Fotograma vacío");
  return stdout;
}
