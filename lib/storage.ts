import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./env";

const BUCKET = "crack-files";
// 50 GiB per browser upload; independent of the project's total storage quota.
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024 * 1024;
const RESUMABLE_CHUNK_BYTES = 6 * 1024 * 1024;

async function uploadResumable(
  supabase: SupabaseClient,
  userId: string,
  path: string,
  file: File | Blob,
): Promise<void> {
  const config = getSupabasePublicConfig();
  if (!config.ok) throw new Error(config.error);
  const endpoint = new URL(config.url);
  endpoint.hostname = endpoint.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co");
  endpoint.pathname = "/storage/v1/upload/resumable";
  endpoint.search = "";
  endpoint.hash = "";

  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session || session.user.id !== userId) {
    throw new Error("No autenticado. Vuelve a iniciar sesión.");
  }

  const { Upload } = await import("tus-js-client");
  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint: endpoint.toString(),
      headers: { authorization: `Bearer ${session.access_token}`, apikey: config.anonKey },
      // Long videos can outlive a JWT. Ask Supabase for the current session on
      // every request, including retries, instead of reusing an expired token.
      onBeforeRequest: async (request) => {
        const { data: { session: current }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !current || current.user.id !== userId) {
          throw new Error("No autenticado. Vuelve a iniciar sesión.");
        }
        request.setHeader("Authorization", `Bearer ${current.access_token}`);
      },
      metadata: {
        bucketName: BUCKET,
        objectName: path,
        contentType: file.type || "application/octet-stream",
        cacheControl: "3600",
      },
      chunkSize: RESUMABLE_CHUNK_BYTES,
      uploadDataDuringCreation: true,
      // Preserve UUID-based non-overwriting uploads. Resume interrupted chunks
      // automatically within this transfer; don't reuse an unrelated upload URL.
      storeFingerprintForResuming: false,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      onError: (cause) => reject(new Error(`Error subiendo archivo: ${cause.message}`)),
      onSuccess: () => resolve(),
    });
    upload.start();
  });
}

export async function uploadFile(
  supabase: SupabaseClient,
  userId: string,
  folder: "images" | "audio" | "drops" | "files",
  file: File | Blob,
  extension: string
): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("Archivo demasiado grande. El máximo es de 50 GB por archivo (50 GiB).");
  }

  const fileName = `${crypto.randomUUID()}.${extension}`;
  const path = `${userId}/${folder}/${fileName}`;

  if (typeof window !== "undefined" && file.size > RESUMABLE_CHUNK_BYTES) {
    await uploadResumable(supabase, userId, path, file);
    return path;
  }

  const { error } = await supabase.storage.from(BUCKET).upload(path, file, {
    upsert: false,
    contentType: file instanceof File ? file.type : undefined,
  });

  if (error) {
    throw new Error(`Error subiendo archivo: ${error.message}`);
  }

  return path;
}

export async function getSignedUrl(
  supabase: SupabaseClient,
  path: string,
  expiresIn = 3600
): Promise<string> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(path, expiresIn);

  if (error || !data?.signedUrl) {
    throw new Error(`Error obteniendo URL: ${error?.message ?? "desconocido"}`);
  }

  return data.signedUrl;
}

export function thumbnailPath(path: string) {
  return path + ".thumb-160.webp";
}

export async function deleteFile(
  supabase: SupabaseClient,
  path: string
): Promise<void> {
  const { error } = await supabase.storage.from(BUCKET).remove([path, thumbnailPath(path)]);
  if (error) {
    throw new Error(`Error eliminando archivo: ${error.message}`);
  }
}

export async function duplicateStorageFile(
  supabase: SupabaseClient,
  sourcePath: string,
  userId: string,
  folder: "images" | "audio" | "files"
): Promise<string> {
  const signedUrl = await getSignedUrl(supabase, sourcePath);
  const response = await fetch(signedUrl);
  if (!response.ok) {
    throw new Error("No se pudo copiar el archivo");
  }

  const blob = await response.blob();
  const ext = sourcePath.split(".").pop()?.toLowerCase() ?? "bin";
  return uploadFile(supabase, userId, folder, blob, ext);
}
