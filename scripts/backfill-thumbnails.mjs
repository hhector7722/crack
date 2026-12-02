// Run only for this explicitly marked production deployment.
if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_GIT_COMMIT_MESSAGE?.includes("[warm-previews]")) {
  const { createClient } = await import("@supabase/supabase-js");
  const { renderThumbnail } = await import("../lib/render-thumbnail.mjs");
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY.trim(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const bucket = client.storage.from("crack-files");
  const { data, error } = await client.from("items").select("file_url,user_id").in("type", ["image","video"]);
  if (error) throw new Error("No se pudo leer el inventario");
  for (const {file_url: source, user_id: owner} of data) {
    if (!source?.startsWith(owner + "/")) continue;
    const target = source + ".thumb-160.webp";
    if ((await bucket.download(target)).data) continue;
    const {data: signed} = await bucket.createSignedUrl(source,120);
    if (!signed) throw new Error("No se pudo leer el original");
    const buffer = await renderThumbnail(signed.signedUrl).catch(() => { throw new Error("No se pudo generar WebP"); });
    const {error: writeError} = await bucket.upload(target, buffer, {contentType:"image/webp"});
    if (writeError && !(await bucket.download(target)).data) throw new Error("No se pudo guardar la miniatura");
  }
  console.info("Miniaturas verificadas", data.length);
}
