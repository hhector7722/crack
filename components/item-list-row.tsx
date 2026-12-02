"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LoaderCircle,
  Mic,
  Paperclip,
  Pin,
  Play,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { LinkCover } from "@/components/link-cover";
import { parseXPostUrl } from "@/lib/link-preview";
import { getSignedUrl, thumbnailPath } from "@/lib/storage";
import {
  cn,
  decodeHtmlEntities,
  displayValue,
  formatRelative,
  getNoteUrl,
} from "@/lib/utils";
import type { Item } from "@/lib/types";

function getKind(item: Item) {
  if (getNoteUrl(item)) return "Enlace";
  if (item.type === "image" || item.type === "video") {
    return item.type === "video" ? "Vídeo" : "Foto";
  }
  if (item.type === "audio") return "Audio";
  if (item.type === "file") return "Archivo";
  return "Nota";
}

function getFileExtension(item: Item) {
  const source = item.file_url || item.title || "";
  const clean = source.split("?")[0];
  const name = clean.split("/").pop() || clean;
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return (ext || "FILE").toUpperCase().slice(0, 5);
}

function getDisplayTitle(item: Item) {
  const linkUrl = getNoteUrl(item);
  const rawTitle =
    displayValue(item.title) === " "
      ? ""
      : item.title?.trim() || item.metadata.link_title?.trim() || "";
  const xPost = linkUrl ? parseXPostUrl(linkUrl) : null;
  if (xPost && /^\d{10,25}$/.test(rawTitle)) {
    return decodeHtmlEntities(item.metadata.link_title && !/^\d{10,25}$/.test(item.metadata.link_title)
      ? item.metadata.link_title
      : "Publicación de @" + xPost.handle);
  }
  return decodeHtmlEntities(rawTitle || linkUrl || getKind(item));
}

function getSummary(item: Item) {
  return decodeHtmlEntities(
    item.metadata.summary || item.content || getKind(item)
  );
}

function seedBars(id: string, count: number) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash << 5) - hash + id.charCodeAt(i);
    hash |= 0;
  }

  return Array.from({ length: count }, (_, index) => {
    const n = Math.abs(Math.sin(hash * (index + 1) * 12.9898) * 43758.5453);
    return 0.24 + (n - Math.floor(n)) * 0.76;
  });
}

function useMediaUrl(path: string | null, onError?: () => void) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }

    let cancelled = false;
    const supabase = createClient();

    void getSignedUrl(supabase, path)
      .then((signedUrl) => {
        if (!cancelled) setUrl(signedUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setUrl(null);
          onError?.();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [path, onError]);

  return url;
}

// Coalesce simultaneous gallery mounts into one Storage signing request.
type PendingPreview = { path: string; resolve: (url: string | null) => void };
let pendingPreviews: PendingPreview[] = [];
let previewTimer: ReturnType<typeof setTimeout> | undefined;
function signPreview(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    pendingPreviews.push({ path, resolve });
    if (previewTimer !== undefined) return;
    previewTimer = setTimeout(async () => {
      previewTimer = undefined;
      const batch = pendingPreviews;
      pendingPreviews = [];
      const paths = [...new Set(batch.map((entry) => entry.path))];
      try {
        const { data } = await createClient().storage.from("crack-files")
          .createSignedUrls(paths, 3600);
        const urls = new Map((data ?? []).map((entry) => [entry.path, entry.signedUrl]));
        batch.forEach((entry) => entry.resolve(urls.get(entry.path) || null));
      } catch {
        batch.forEach((entry) => entry.resolve(null));
      }
    }, 20);
  });
}

// If a server decoder cannot read this format, let the device make the small
// poster once. Only a visible tile whose thumbnail request failed reaches here.
function DevicePreview({ path, video, onReady, onError }: {
  path: string;
  video: boolean;
  onReady: () => void;
  onError: () => void;
}) {
  const source = useMediaUrl(path, onError);
  const [poster, setPoster] = useState<string | null>(null);
  function saveFrame(media: HTMLImageElement | HTMLVideoElement) {
    const [width, height] = media instanceof HTMLVideoElement
      ? [media.videoWidth, media.videoHeight] : [media.naturalWidth, media.naturalHeight];
    const side = Math.min(width, height);
    if (!side) return;
    onReady();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(media, (width-side)/2, (height-side)/2, side, side, 0, 0, 160, 160);
    canvas.toBlob((blob) => {
      if (!blob) return;
      setPoster(URL.createObjectURL(blob));
      if (blob.type === "image/webp") {
        void createClient().storage.from("crack-files").upload(thumbnailPath(path), blob, { contentType: blob.type });
      }
    }, "image/webp", 0.55);
  }
  useEffect(() => () => { if (poster) URL.revokeObjectURL(poster); }, [poster]);
  if (!source) return null;
  if (video && !poster) return <video src={source + "#t=0.1"} crossOrigin="anonymous" muted playsInline
    preload="metadata" onError={onError} onLoadedData={e => saveFrame(e.currentTarget)} onSeeked={e => saveFrame(e.currentTarget)}
    className="h-full w-full object-cover" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={poster || source} crossOrigin="anonymous" alt="" className="h-full w-full object-cover"
    onError={onError} onLoad={poster ? onReady : e => saveFrame(e.currentTarget)} />;
}

function MediaThumbnail({ item }: { item: Item }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const showError = useCallback(() => setStatus("error"), []);
  const video = item.type === "video";
  const route = `/api/thumbnail/${item.id}?v=${encodeURIComponent(item.file_url ?? "")}`;
  useEffect(() => {
    let active = true;
    if (!item.file_url || item.metadata?.extra) {
      setUrl(route);
    } else {
      void signPreview(thumbnailPath(item.file_url)).then((signed) => {
        if (active) setUrl(signed || route);
      });
    }
    return () => { active = false; };
  }, [item.file_url, item.metadata?.extra, route]);
  return (
    <div className="relative h-full w-full bg-zinc-900" aria-busy={status === "loading"}>
      <div className={cn(
        "absolute inset-0 transition-opacity duration-150 ease-out motion-reduce:transition-none",
        status === "ready" ? "opacity-100" : "opacity-0"
      )}>
        {url && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" loading="lazy" decoding="async"
            onLoad={() => setStatus("ready")}
            onError={() => {
              if (url !== route) setUrl(route);
              else {
                setFailed(true);
                if (item.metadata?.extra || !item.file_url) showError();
              }
            }}
            className="h-full w-full object-cover" />
        ) : failed && item.file_url && !item.metadata?.extra ? (
          <DevicePreview path={item.file_url} video={video}
            onReady={() => setStatus("ready")} onError={showError} />
        ) : null}
        {video && <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15">
          <Play className="h-5 w-5 fill-white text-white drop-shadow" />
        </span>}
      </div>
      {status !== "ready" && (
        <span className="pointer-events-none absolute inset-0 grid place-items-center text-zinc-400">
          {status === "loading" ? (
            <LoaderCircle aria-hidden className="h-4 w-4 motion-safe:animate-spin" />
          ) : video ? <Play aria-hidden className="h-4 w-4" /> : <Paperclip aria-hidden className="h-4 w-4" />}
        </span>
      )}
    </div>
  );
}

function ItemVisual({ item }: { item: Item }) {
  const linkUrl = getNoteUrl(item);
  const summary = getSummary(item);
  const bars = useMemo(() => seedBars(item.id, 18), [item.id]);
  if ((item.type === "image" || item.type === "video") && item.file_url) {
    return <MediaThumbnail key={item.file_url} item={item} />;
  }

  if (linkUrl) {
    return <LinkCover item={item} />;
  }

  if (item.type === "audio") {
    return (
      <div className="flex h-full w-full items-center gap-2 bg-zinc-900 px-2.5">
        <Mic className="h-4 w-4 shrink-0 text-zinc-500" />
        <div className="flex h-7 min-w-0 flex-1 items-center gap-[2px]">
          {bars.map((bar, index) => (
            <span
              key={index}
              className="min-w-0 flex-1 rounded-full bg-zinc-600"
              style={{ height: Math.round(bar * 100) + "%" }}
            />
          ))}
        </div>
      </div>
    );
  }

  if (item.type === "file") {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-zinc-900 text-zinc-500">
        <Paperclip className="h-4 w-4" />
        <span className="text-[11px] font-bold tracking-wide text-zinc-300">
          {getFileExtension(item)}
        </span>
      </div>
    );
  }

  const previewText = decodeHtmlEntities(item.content || item.metadata.summary || "");
  return (
    <div className="h-full w-full overflow-hidden bg-zinc-100">
      <div className="flex h-full w-full flex-col overflow-hidden bg-zinc-100 px-[9%] py-[8%] text-left">
        <span className="mb-1 shrink-0 whitespace-normal break-words [overflow-wrap:anywhere] text-[8px] font-bold leading-[9px] text-zinc-800">
          {getDisplayTitle(item)}
        </span>
        <p className="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap break-words text-[7px] leading-[9px] text-zinc-600">
          {previewText || summary}
        </p>
      </div>
    </div>
  );
}

export function CompactItemTile({
  item,
  onOpen,
  gridMode = false,
}: {
  item: Item;
  onOpen: () => void;
  gridMode?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={getDisplayTitle(item)}
      className={cn(
        "crack-premium-card block shrink-0 overflow-hidden rounded-[15px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400",
        gridMode ? "w-full min-w-0" : "w-[6.75rem]"
      )}
    >
      <div className={cn(
        "relative w-full overflow-hidden bg-zinc-900",
        "aspect-square"
      )}>
        <ItemVisual item={item} />
      </div>
    </button>
  );
}

export function PinnedItemTile({
  item,
  onOpen,
}: {
  item: Item;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={getDisplayTitle(item)}
      title="Mantén pulsado para cambiar el orden"
      className="crack-premium-card block aspect-square w-full min-w-0 overflow-hidden rounded-[15px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
    >
      <ItemVisual item={item} />
    </button>
  );
}

export function ItemListRow({
  item,
  onOpen,
  compact = false,
}: {
  item: Item;
  onOpen: () => void;
  compact?: boolean;
}) {
  const mediaUrl = useMediaUrl(!compact && item.type === "audio" ? item.file_url : null);
  const title = getDisplayTitle(item);
  const isLink = Boolean(getNoteUrl(item));
  const summary = isLink ? "" : getSummary(item);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        "crack-premium-card group mb-2.5 flex w-full items-center rounded-2xl text-left outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70",
        compact ? "min-h-[4.25rem] gap-2.5 px-3 py-2" : isLink ? "min-h-24 gap-3 px-3 py-2.5" : "min-h-20 gap-3 px-3 py-2.5"
      )}
    >
      <div
        className={cn(
          "relative shrink-0 overflow-hidden rounded-xl bg-zinc-900",
          compact ? "h-[3.25rem] w-[3.25rem]" : isLink ? "h-20 w-20" : "h-16 w-16"
        )}
      >
        <ItemVisual item={item} />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <p className={cn("line-clamp-2 font-semibold leading-snug text-zinc-100", isLink ? "text-[15px]" : "text-sm")}>
            {title}
          </p>
          {item.pinned ? (
            <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-zinc-300 text-zinc-300" />
          ) : null}
        </div>

        {!compact && summary ? (
          <p className="mt-1 line-clamp-1 text-xs text-zinc-500">{summary}</p>
        ) : null}

        {!isLink ? (
          <div className="mt-1 flex items-center gap-2 text-[10px] text-zinc-600">
            <span>{getKind(item)}</span>
            <span aria-hidden>·</span>
            <span>{formatRelative(item.created_at)}</span>
          </div>
        ) : null}

        {!compact && item.type === "audio" && mediaUrl ? (
          <audio
            controls
            preload="none"
            src={mediaUrl}
            className={cn("mt-2 h-9 w-full max-w-sm", "[color-scheme:dark]")}
            onClick={(event) => event.stopPropagation()}
          />
        ) : null}
      </div>
    </div>
  );
}
