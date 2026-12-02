import { renderThumbnail } from "@/lib/render-thumbnail.mjs";
import { createClient } from "@/lib/supabase/server";
import { thumbnailPath } from "@/lib/storage";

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
    const { data } = await bucket.createSignedUrl(item.file_url, 120);
    if (!data) return new Response(null, { status: 404 });
    const preview = await renderThumbnail(data.signedUrl);
    const { error } = await bucket.upload(path, preview, { contentType: "image/webp" });
    if (error && error.message !== "The resource already exists") {
      console.warn("No se pudo guardar la miniatura", id, error.name);
    }
    return new Response(new Uint8Array(preview), { headers });
  } catch {
    return new Response(null, { status: 422, headers: { "Cache-Control": "no-store" } });
  }
}
