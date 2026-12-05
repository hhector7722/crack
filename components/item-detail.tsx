"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Loader2, Link2, LockKeyhole, Pencil, Trash2, Share2, Sparkles, Pin, Save, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { AppModal } from "@/components/app-modal";
import { LinkDetailPanel } from "@/components/link-detail-panel";
import { createClient } from "@/lib/supabase/client";
import { updateItem, deleteItem, recordItemOpened } from "@/lib/items";
import { getSignedUrl, deleteFile } from "@/lib/storage";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import {
  classificationColor,
  classificationLabel,
  displayValue,
  getNoteUrl,
  cn,
} from "@/lib/utils";
import type { Item, ClassificationType, Priority } from "@/lib/types";
import { CarouselSwipeDots, useCarouselSlide } from "@/lib/ui/use-carousel-slide";
import { PdfDocumentViewer } from "@/components/pdf-document-viewer";
import { ImageViewer } from "@/components/image-viewer";

interface ItemDetailProps {
  item: Item;
  carouselItems?: Item[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: (item: Item) => void;
  onOpened?: (id: string, openedAt: string) => void;
  onDeleted: () => void;
}

export function ItemDetail({
  item: initialItem,
  carouselItems,
  open,
  onOpenChange,
  onUpdated,
  onOpened,
  onDeleted,
}: ItemDetailProps) {
  const openedThisCycleRef = useRef(new Set<string>());
  const {
    activeIndex,
    activeItem,
    canSwipe,
    startSlide,
    buildCarouselPanelSlide,
  } = useCarouselSlide({
    items: carouselItems ?? [initialItem],
    open,
    initialItemKey: initialItem.id,
    getItemKey: (i) => i.id,
    enabled: Boolean(carouselItems && carouselItems.length > 1),
    canSlide: true,
  });

  const currentItem = activeItem ?? initialItem;

  useEffect(() => {
    if (!open) {
      openedThisCycleRef.current.clear();
      return;
    }
    if (openedThisCycleRef.current.has(currentItem.id)) return;
    openedThisCycleRef.current.add(currentItem.id);

    void recordItemOpened(createClient(), currentItem.id)
      .then((openedAt) => onOpened?.(currentItem.id, openedAt))
      .catch(() => {
        openedThisCycleRef.current.delete(currentItem.id);
      });
  }, [currentItem.id, onOpened, open]);

  const panelSlide = buildCarouselPanelSlide((slideItem) =>
    getNoteUrl(slideItem) ? (
      <LinkDetailPanel
        key={slideItem.id}
        item={slideItem}
        onOpenChange={onOpenChange}
        onUpdated={onUpdated}
        onDeleted={onDeleted}
      />
    ) : (
      <ItemDetailPanel
        key={slideItem.id}
        item={slideItem}
        open={open}
        onOpenChange={onOpenChange}
        onUpdated={onUpdated}
        onDeleted={onDeleted}
      />
    )
  );

  return (
    <AppModal
      open={open}
      onOpenChange={onOpenChange}
      size={getNoteUrl(currentItem) ? "wide" : currentItem.type === "image" ? "fullscreen" : "fixed"}
      className={getNoteUrl(currentItem) ? "h-[min(78dvh,680px)]" : undefined}
      onSwipeLeft={canSwipe && !panelSlide ? () => startSlide(1) : undefined}
      onSwipeRight={canSwipe && !panelSlide ? () => startSlide(-1) : undefined}
      panelSlide={panelSlide}
      belowPanel={
        canSwipe ? (
          <CarouselSwipeDots activeIndex={activeIndex} total={carouselItems?.length ?? 0} />
        ) : undefined
      }
    >
      {getNoteUrl(currentItem) ? (
        <LinkDetailPanel
          key={currentItem.id}
          item={currentItem}
          onOpenChange={onOpenChange}
          onUpdated={onUpdated}
          onDeleted={onDeleted}
        />
      ) : (
        <ItemDetailPanel
          key={currentItem.id}
          item={currentItem}
          onImageSwipe={canSwipe && !panelSlide ? startSlide : undefined}
          open={open}
          onOpenChange={onOpenChange}
          onUpdated={onUpdated}
          onDeleted={onDeleted}
        />
      )}
    </AppModal>
  );
}

function ItemDetailPanel({
  item,
  open,
  onOpenChange,
  onUpdated,
  onDeleted,
  onImageSwipe,
}: Omit<ItemDetailProps, "carouselItems" | "onOpened"> & { onImageSwipe?: (offset: 1 | -1) => void }) {
  const [title, setTitle] = useState(item.title ?? "");
  const [content, setContent] = useState(item.content ?? "");
  const [tags, setTags] = useState(item.metadata.tags?.join(", ") ?? "");
  const [classificationType, setClassificationType] = useState<ClassificationType | undefined>(
    item.metadata.classification_type
  );
  const [priority, setPriority] = useState<Priority | undefined>(item.metadata.priority);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [linkImage, setLinkImage] = useState<string | null>(item.metadata.link_image ?? null);
  const [linkDescription, setLinkDescription] = useState<string | null>(
    item.metadata.link_description ?? null
  );
  const isUnclassified =
    !item.metadata.classification_type && item.metadata.classification_status === "failed";

  const url = getNoteUrl(item);

  useEffect(() => {
    if (!open || !url || (item.metadata.link_image && item.metadata.link_description)) return;
    const url_ = url;
    let cancelled = false;
    async function loadLinkPreview() {
      try {
        const res = await fetch(`/api/link-preview?url=${encodeURIComponent(url_)}`);
        const data = (await res.json()) as {
          title?: string | null;
          image?: string | null;
          description?: string | null;
        };
        if (!cancelled) {
          if (!item.metadata.link_image && data.image) setLinkImage(data.image);
          if (!item.metadata.link_description && data.description) setLinkDescription(data.description);
        }
      } catch {}
    }
    void loadLinkPreview();
    return () => {
      cancelled = true;
    };
  }, [open, url, item.metadata.link_image, item.metadata.link_description]);

  useEffect(() => {
    if (!open || !item.file_url) return;

    let cancelled = false;

    async function loadMedia() {
      setLoadingMedia(true);
      try {
        const supabase = createClient();
        const url = await getSignedUrl(supabase, item.file_url!);
        if (!cancelled) setMediaUrl(url);
      } catch {
        if (!cancelled) setMediaUrl(null);
      } finally {
        if (!cancelled) setLoadingMedia(false);
      }
    }

    void loadMedia();
    return () => {
      cancelled = true;
    };
  }, [open, item.file_url]);

  function getYouTubeId(url: string): string | null {
    try {
      const u = new URL(url);
      if (u.hostname.includes("youtube.com") || u.hostname.includes("youtu.be")) {
        return u.hostname.includes("youtu.be") ? u.pathname.slice(1) : u.searchParams.get("v");
      }
    } catch {}
    return null;
  }

  async function handleSave() {
    setSaving(true);
    try {
      const supabase = createClient();
      const updated = await updateItem(supabase, item.id, {
        title,
        content,
        metadata: {
          ...item.metadata,
          tags: tags
            .split(",")
            .map((t) => t.trim().toLowerCase())
            .filter(Boolean),
          classification_type: classificationType,
          priority,
        },
      });
      onUpdated(updated);
      setMode("view");
    } catch {
      alert("Error guardando cambios");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm("¿Eliminar este elemento?\nEsta acción no se puede deshacer.")) return;
    try {
      const supabase = createClient();
      if (item.file_url) {
        await deleteFile(supabase, item.file_url);
      }
      await deleteItem(supabase, item.id);
      onDeleted();
      onOpenChange(false);
    } catch {
      alert("Error eliminando item");
    }
  }

  async function handleTogglePin() {
    if (pinning) return;
    setPinning(true);
    try {
      const updated = await updateItem(createClient(), item.id, {
        pinned: !item.pinned,
      });
      onUpdated(updated);
    } catch {
      alert("No se pudo cambiar el fijado");
    } finally {
      setPinning(false);
    }
  }

  async function handleToggleExtra() {
    if (item.type !== "image" && item.type !== "video") return;
    try {
      const nextExtra = item.metadata.extra !== true;
      const { error } = await createClient().rpc("set_item_extra", {
        p_item_id: item.id,
        p_extra: nextExtra,
      });
      if (error) throw error;
      onUpdated({
        ...item,
        metadata: { ...item.metadata, extra: nextExtra },
      });
    } catch {
      alert("No se pudo cambiar la categoría");
    }
  }

  async function handleDownload() {
    if (!item.file_url || downloading) return;
    setDownloading(true);
    setDownloadMessage("");
    try {
      const storedName = item.file_url.split("/").pop() || "archivo";
      const extension = storedName.includes(".") ? storedName.slice(storedName.lastIndexOf(".")) : "";
      const base = (item.title || storedName).replace(/[\\/:*?"<>|]/g, "_");
      const filename = extension && !base.toLowerCase().endsWith(extension.toLowerCase()) ? base + extension : base;
      const { data, error } = await createClient().storage.from("crack-files").createSignedUrl(item.file_url, 3600, { download: filename });
      if (error || !data?.signedUrl) throw new Error("No se pudo preparar la descarga");
      const anchor = document.createElement("a");
      anchor.href = data.signedUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setDownloadMessage("Descarga solicitada");
    } catch {
      setDownloadMessage("No se pudo iniciar la descarga");
    } finally {
      setDownloading(false);
    }
  }

  async function handleShare() {
    if (item.type === "audio" || item.type === "image" || item.type === "video") {
      const fileUrl = mediaUrl;
      if (fileUrl && navigator.share) {
        try {
          const res = await fetch(fileUrl);
          const blob = await res.blob();
          const ext =
            item.type === "audio" ? "webm" : item.type === "video" ? "mp4" : "jpg";
          const file = new File([blob], `crack-${item.id}.${ext}`, { type: blob.type });
          await navigator.share({ files: [file] });
          return;
        } catch {}
      }
      const fallbackText = item.title ?? "Crack";
      if (navigator.share) {
        await navigator.share({ title: fallbackText }).catch(() => {});
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(fallbackText).catch(() => {});
      }
      return;
    }

    const shareData: ShareData = {
      title: item.title ?? "Crack",
      text: item.content ?? item.title ?? undefined,
      url: url ?? undefined,
    };
    if (navigator.share) {
      navigator.share(shareData).catch(() => {});
    } else if (navigator.clipboard) {
      const text = [item.title, item.content].filter(Boolean).join("\n");
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  return (
    <>
      <div className="mb-3 flex shrink-0 items-center justify-between gap-1.5">
        <time
          dateTime={item.created_at}
          title={format(new Date(item.created_at), "d 'de' MMMM yyyy 'a las' H:mm", { locale: es })}
          className="min-w-0 shrink-0 whitespace-nowrap text-[10px] text-zinc-400"
        >
          {format(new Date(item.created_at), "dd/MM/yy")}
        </time>
        {mode === "view" ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <button type="button" onClick={() => void handleTogglePin()} disabled={pinning}
              aria-label={item.pinned ? "Desfijar" : "Fijar"} title={item.pinned ? "Desfijar" : "Fijar"}
              className="flex h-8 w-7 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700 disabled:opacity-50">
              <Pin className={cn("h-4 w-4", item.pinned && "fill-current")} />
            </button>
            {item.file_url && (item.type === "image" || item.type === "video" || item.type === "file" || item.type === "audio") ? (
              <button type="button" onClick={() => void handleDownload()} disabled={downloading} aria-label="Descargar" title="Descargar"
                className="flex h-8 w-7 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700 disabled:opacity-50">
                {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              </button>
            ) : null}
            <button type="button" onClick={() => void handleShare()} aria-label="Compartir" title="Compartir"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700">
              <Share2 className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setMode("edit")} aria-label="Editar" title="Editar"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700">
              <Pencil className="h-4 w-4" />
            </button>
            {(item.type === "image" || item.type === "video") ? (
              <button type="button" onClick={() => void handleToggleExtra()}
                aria-label={item.metadata.extra ? "Sacar de Extra" : "Mover a Extra"}
                title={item.metadata.extra ? "Sacar de Extra" : "Mover a Extra"}
                className="flex h-8 w-7 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700">
                <LockKeyhole className="h-4 w-4" />
              </button>
            ) : null}
            <button type="button" onClick={() => void handleDelete()} aria-label="Eliminar" title="Eliminar"
              className="flex h-8 w-7 items-center justify-center rounded-lg text-red-300 active:bg-red-950/50">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={() => setMode("view")} aria-label="Cancelar" title="Cancelar"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700">
              <X className="h-4 w-4" />
            </button>
            <button type="button" onClick={async () => {
              const text = [title, content].filter(Boolean).join("\n");
              if (!text.trim()) return;
              try {
                const res = await fetch("/api/classify", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ transcript: text }),
                });
                if (!res.ok) return;
                const data = await res.json();
                if (data.title) setTitle(data.title);
                if (data.type) setClassificationType(data.type);
                if (data.tags) setTags(data.tags);
                if (data.priority) setPriority(data.priority);
              } catch {}
            }} aria-label="Clasificar" title="Clasificar"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-300 active:bg-zinc-700">
              <Sparkles className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => void handleSave()} disabled={saving}
              aria-label={saving ? "Guardando" : "Guardar"} title={saving ? "Guardando" : "Guardar"}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-100 active:bg-zinc-700 disabled:opacity-50">
              <Save className="h-4 w-4" />
            </button>
          </div>
        )}
        {item.type === "image" && !url ? (
          <button type="button" onClick={() => onOpenChange(false)} aria-label="Cerrar imagen" title="Cerrar imagen"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-100 active:bg-zinc-700">
            <X className="h-5 w-5" />
          </button>
        ) : null}
      </div>

      {downloadMessage ? <p role="status" className="mb-2 text-xs text-zinc-400">{downloadMessage}</p> : null}

      {!url && (classificationType || isUnclassified) ? (
        <div className="mb-4">
          {classificationType ? (
            <Badge className={cn("w-fit", classificationColor(classificationType))}>
              {classificationLabel(classificationType)}
            </Badge>
          ) : (
            <Badge className="w-fit border-zinc-600 bg-zinc-800/80 text-zinc-300">
              Sin clasificar
            </Badge>
          )}
        </div>
      ) : null}

      {mode === "view" ? (
        <div className={cn("flex min-h-0 flex-1 flex-col", (item.type === "note" || item.type === "audio") && !url && "overflow-y-auto overscroll-contain")}>
          {url ? (
            <div className="flex min-h-0 flex-1 flex-col justify-evenly text-left gap-3 pb-2">
              {(() => {
                const videoId = getYouTubeId(url);
                const thumbUrl = videoId
                  ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
                  : linkImage || null;
                return (
                  <>
                    {thumbUrl ? (
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="relative mx-auto flex min-h-0 flex-1 items-center justify-center w-full"
                      >
                        <img
                          src={thumbUrl}
                          alt={item.title || ""}
                          className="max-h-full max-w-full rounded-lg object-contain"
                        />
                      </a>
                    ) : (
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mx-auto flex min-h-0 flex-1 aspect-video w-full max-w-lg items-center justify-center rounded-lg bg-zinc-900"
                      >
                        <Link2 className="h-10 w-10 text-zinc-600" />
                      </a>
                    )}
                    <div className="flex flex-col gap-1 shrink-0">
                      {item.title && (
                        <p className="text-sm font-semibold text-zinc-100">
                          {item.title}
                        </p>
                      )}
                      {linkDescription && (
                        <p className="whitespace-pre-wrap text-sm text-zinc-400">
                          {linkDescription}
                        </p>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          ) : item.type === "image" ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando imagen...</p>
              ) : mediaUrl ? (
                <ImageViewer key={mediaUrl} src={mediaUrl} alt={item.title || "Imagen"} onSwipe={onImageSwipe} />
              ) : (
                <p className="text-sm text-red-400">No se pudo cargar la imagen</p>
              )}
            </div>
          ) : item.type === "video" ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando vídeo...</p>
              ) : mediaUrl ? (
                <video
                  controls
                  src={mediaUrl}
                  playsInline
                  className="max-h-full max-w-full rounded-lg"
                />
              ) : (
                <p className="text-sm text-red-400">No se pudo cargar el vídeo</p>
              )}
            </div>
          ) : item.type === "audio" ? (
            <div className="flex flex-col gap-3">
              {item.content ? (
                <div className="prose prose-invert max-w-none">
                  <p className="whitespace-pre-wrap text-zinc-300">{item.content}</p>
                </div>
              ) : (
                <p className="text-sm text-zinc-500">Transcripción pendiente</p>
              )}
              {isUnclassified ? (
                <p className="text-sm text-zinc-500">Sin clasificar</p>
              ) : null}
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando audio...</p>
              ) : mediaUrl ? (
                <audio controls src={mediaUrl} className="w-full" />
              ) : null}
            </div>
          ) : item.type === "file" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {loadingMedia ? (
                <div className="flex flex-1 items-center justify-center">
                  <p className="text-sm text-zinc-500">Cargando...</p>
                </div>
              ) : mediaUrl ? (
                item.file_url?.toLowerCase().endsWith(".pdf") ? (
                  <PdfDocumentViewer
                    key={item.id}
                    url={mediaUrl}
                    itemId={item.id}
                    title={item.title || "Documento"}
                  />
                ) : (
                  <iframe
                    src={mediaUrl}
                    className="h-full w-full rounded-lg"
                    title={item.title || "Archivo"}
                  />
                )
              ) : (
                <div className="flex flex-1 items-center justify-center">
                  <p className="text-sm text-red-400">No se pudo cargar el archivo</p>
                </div>
              )}
            </div>
          ) : (
            <div className="flex min-h-full shrink-0 flex-col">
              <p className="whitespace-pre-wrap break-words text-zinc-300 select-text">
                {item.content || "Sin contenido"}
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
          {/* Media preview — same as view mode */}
          {url ? (
            <div className="flex min-h-0 flex-col shrink-0 gap-2 h-40">
              {(() => {
                const videoId = getYouTubeId(url);
                const thumbUrl = videoId
                  ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
                  : linkImage || null;
                return (
                  <>
                    {thumbUrl ? (
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="relative mx-auto flex min-h-0 flex-1 items-center justify-center w-full"
                      >
                        <img
                          src={thumbUrl}
                          alt={item.title || ""}
                          className="max-h-full max-w-full rounded-lg object-contain"
                        />
                      </a>
                    ) : (
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mx-auto flex min-h-0 flex-1 aspect-video w-full max-w-lg items-center justify-center rounded-lg bg-zinc-900"
                      >
                        <Link2 className="h-10 w-10 text-zinc-600" />
                      </a>
                    )}
                  </>
                );
              })()}
            </div>
          ) : item.type === "image" ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando imagen...</p>
              ) : mediaUrl ? (
                <ImageViewer key={mediaUrl} src={mediaUrl} alt={title || "Imagen"} />
              ) : (
                <p className="text-sm text-red-400">No se pudo cargar la imagen</p>
              )}
            </div>
          ) : item.type === "video" ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando vídeo...</p>
              ) : mediaUrl ? (
                <video
                  controls
                  src={mediaUrl}
                  playsInline
                  className="max-h-full max-w-full rounded-lg"
                />
              ) : (
                <p className="text-sm text-red-400">No se pudo cargar el vídeo</p>
              )}
            </div>
          ) : item.type === "audio" ? (
            <div className="flex flex-col gap-3">
              {content ? (
                <div className="prose prose-invert max-w-none">
                  <p className="whitespace-pre-wrap text-zinc-300">{content}</p>
                </div>
              ) : null}
              {loadingMedia ? (
                <p className="text-sm text-zinc-500">Cargando audio...</p>
              ) : mediaUrl ? (
                <audio controls src={mediaUrl} className="w-full" />
              ) : null}
            </div>
          ) : null}

          {/* Edit fields */}
          <div className="space-y-4">
            <div>
              <label className="mb-1 block text-sm text-zinc-400">Título</label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input-float"
              />
            </div>

            {item.type === "audio" ? (
              <>
                <div>
                  <label className="mb-1 block text-sm text-zinc-400">
                    Transcripción
                  </label>
                  <Textarea
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    rows={6}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-sm text-zinc-400">Tipo IA</label>
                    <select
                      value={classificationType ?? "note"}
                      onChange={(e) =>
                        setClassificationType(e.target.value as ClassificationType)
                      }
                      className="select-float"
                    >
                      <option value="note">Nota</option>
                      <option value="reminder">Recordatorio</option>
                      <option value="important">Importante</option>
                      <option value="info">Info</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-sm text-zinc-400">
                      Prioridad
                    </label>
                    <select
                      value={priority ?? "medium"}
                      onChange={(e) => setPriority(e.target.value as Priority)}
                      className="select-float"
                    >
                      <option value="high">Alta</option>
                      <option value="medium">Media</option>
                      <option value="low">Baja</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-sm text-zinc-400">Tags</label>
                  <input
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    className="input-float"
                  />
                </div>

                {item.metadata.duration_seconds ? (
                  <p className="text-sm text-zinc-500">
                    Duración: {displayValue(item.metadata.duration_seconds)}s
                  </p>
                ) : null}
              </>
            ) : null}

            {item.type === "note" ? (
              <div>
                <label className="mb-1 block text-sm text-zinc-400">Contenido</label>
                <Textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={8}
                />
              </div>
            ) : null}

            {item.type === "image" || item.type === "video" || url ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-sm text-zinc-400">Tipo IA</label>
                  <select
                    value={classificationType ?? "note"}
                    onChange={(e) =>
                      setClassificationType(e.target.value as ClassificationType)
                    }
                    className="select-float"
                  >
                    <option value="note">Nota</option>
                    <option value="reminder">Recordatorio</option>
                    <option value="important">Importante</option>
                    <option value="info">Info</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-sm text-zinc-400">
                    Prioridad
                  </label>
                  <select
                    value={priority ?? "medium"}
                    onChange={(e) => setPriority(e.target.value as Priority)}
                    className="select-float"
                  >
                    <option value="high">Alta</option>
                    <option value="medium">Media</option>
                    <option value="low">Baja</option>
                  </select>
                </div>
              </div>
            ) : null}

            {item.type !== "audio" ? (
              <div>
                <label className="mb-1 block text-sm text-zinc-400">Tags</label>
                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  className="input-float"
                />
              </div>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
