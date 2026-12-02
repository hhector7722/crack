import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ffmpeg from "ffmpeg-static";
import sharp from "sharp";
import { createClient } from "@/lib/supabase/server";
import { thumbnailPath } from "@/lib/storage";

const run = promisify(execFile);
const size = 160;

async function videoFrame(source: string) {
  if (!ffmpeg) throw new Error("FFmpeg no disponible");
  const { stdout } = await run(ffmpeg, [
    "-nostdin", "-v", "error", "-protocol_whitelist", "https,tls,tcp",
    "-format_whitelist", "mov,matroska,webm,avi,mpegts,mpeg,ogg,asf,flv",
    "-threads", "1", "-i", source, "-map", "0:v:0", "-frames:v", "1",
    "-an", "-vf", `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size}`,
    "-threads", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-",
  ], { encoding: "buffer", timeout: 20000, maxBuffer: 1024 * 1024 });
  return stdout;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  // La consulta aplica la política de lectura del elemento, incluido el acceso a Extra.
  const { data: item } = await supabase.from("items")
    .select("type,file_url,user_id,metadata").eq("id", id).maybeSingle();
  if (!item?.file_url?.startsWith(item.user_id + "/") || !["image", "video"].includes(item.type)) {
    return new Response(null, { status: 404 });
  }

  const bucket = supabase.storage.from("crack-files");
  const path = thumbnailPath(item.file_url);
  const headers = {
    "Content-Type": "image/webp",
    "Cache-Control": item.metadata?.extra ? "private, no-store" : "private, max-age=86400",
    "Vary": "Cookie",
  };
  const cached = await bucket.download(path);
  if (cached.data) return new Response(cached.data, { headers });

  try {
    let source: Buffer;
    if (item.type === "video") {
      const { data } = await bucket.createSignedUrl(item.file_url, 120);
      if (!data) return new Response(null, { status: 404 });
      source = await videoFrame(data.signedUrl);
    } else {
      const { data } = await bucket.download(item.file_url);
      if (!data) return new Response(null, { status: 404 });
      source = Buffer.from(await data.arrayBuffer());
    }
    const preview = await sharp(source).rotate().resize(size, size, { fit: "cover" })
      .webp({ quality: 55 }).toBuffer();
    const { error } = await bucket.upload(path, preview, { contentType: "image/webp" });
    if (error && error.message !== "The resource already exists") {
      console.warn("No se pudo guardar la miniatura", id, error.name);
    }
    return new Response(new Uint8Array(preview), { headers });
  } catch {
    return new Response(null, { status: 422, headers: { "Cache-Control": "no-store" } });
  }
}
