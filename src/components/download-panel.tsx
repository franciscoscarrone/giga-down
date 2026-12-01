"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MediaItem, MediaResult, MediaVariant, Platform } from "@/core/types";
import { useDeviceOS, usePersistentStore } from "@/hooks/use-client-state";
import {
  AudioError,
  audioAvailability,
  audioSourceVariant,
  buildAudioFilename,
  MAX_AUDIO_SECONDS,
  videoToMp3,
} from "@/lib/client/audio";
import type { DeviceOS } from "@/lib/client/device";
import { canShareFile, DownloadError, downloadMedia, saveFile } from "@/lib/client/download";
import { qualityPreferenceStore } from "@/lib/client/preferences";
import { formatBytes } from "@/lib/format";
import { CheckIcon, DownloadIcon, ExternalIcon, RetryIcon, ShareIcon } from "./icons";
import { pickDefaultVariant, QUALITY_LABEL, QUALITY_NOTE, variantLabel } from "./quality";

type Format = "video" | "audio";

type Phase =
  | { kind: "idle" }
  | { kind: "downloading"; progress: number | undefined }
  /** Solo audio: el video ya está bajado y se está pasando a MP3. */
  | { kind: "converting"; progress: number | undefined }
  | { kind: "share"; file: File }
  | { kind: "done" }
  | { kind: "blocked"; variant: MediaVariant }
  | { kind: "expired" }
  | { kind: "failed"; title: string; hint: string };

const HELP: Record<DeviceOS, string> = {
  ios: "En iPhone: tocá “Guardar en Fotos” y elegí Guardar video. Si se abre el reproductor, usá Compartir → Guardar video.",
  android:
    "En Android: queda en Descargas y aparece en la galería. Si se abre el reproductor, tocá ⋮ → Descargar.",
  desktop: "Se guarda en tu carpeta de Descargas.",
};

const AUDIO_HELP: Record<DeviceOS, string> = {
  ios: "En iPhone: tocá “Guardar MP3” y elegí Guardar en Archivos. Se baja el video y el audio se saca en el teléfono.",
  android:
    "En Android: queda en Descargas y lo abrís desde Archivos o tu app de música. Se baja el video y el audio se saca en el teléfono.",
  desktop: "Se guarda en tu carpeta de Descargas. Se baja el video y el audio se saca acá mismo.",
};

/** Qué decirle al usuario cuando falla el MP3. */
function audioFailure(error: unknown): Extract<Phase, { kind: "failed" }> {
  if (error instanceof AudioError && error.kind === "decode") {
    return {
      kind: "failed",
      title: "No se pudo leer el audio de este video.",
      hint: "Puede que no tenga sonido. Probá bajando el video.",
    };
  }
  if (error instanceof AudioError && error.kind === "unsupported") {
    return {
      kind: "failed",
      title: "Este navegador no puede pasar el audio a MP3.",
      hint: "Probá con Chrome o Safari actualizados, o bajá el video.",
    };
  }
  return {
    kind: "failed",
    title: "No se pudo pasar el audio a MP3.",
    hint: "Probá de nuevo. Si sigue fallando, bajá el video.",
  };
}

const AUDIO_BLOCKED: Extract<Phase, { kind: "failed" }> = {
  kind: "failed",
  title: "El navegador no dejó bajar el video para sacarle el audio.",
  hint: "Probá de nuevo en un rato, o bajá el video desde otra pestaña.",
};

interface DownloadPanelProps {
  media: MediaResult;
  /** El video del post que se va a bajar. */
  item: MediaItem;
  platform: Platform | undefined;
  onNotice(message: string): void;
  onRefresh(): void;
}

/** Texto del botón: "sin marca de agua" solo tiene sentido en las redes que la ponen. */
function downloadLabel(media: MediaResult, item: MediaItem, platform: Platform | undefined) {
  if (platform?.watermarked ?? true) return "Descargar sin marca de agua";
  if (media.items.length > 1) return `Descargar video ${media.items.indexOf(item) + 1}`;
  return "Descargar video";
}

export function DownloadPanel({ media, item, platform, onNotice, onRefresh }: DownloadPanelProps) {
  const os = useDeviceOS();
  const preferences = usePersistentStore(qualityPreferenceStore);
  const target = preferences[media.platform] ?? platform?.defaultQuality ?? "sd";
  const clean = item.variants.filter((v) => !v.watermark);
  const watermarked = item.variants.find((v) => v.watermark);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const selected =
    clean.find((v) => v.id === chosenId) ?? pickDefaultVariant(item.variants, target);
  const audio = audioAvailability(item);
  const audioSource = audio === "ok" ? audioSourceVariant(item) : undefined;
  const [format, setFormat] = useState<Format>("video");
  const wantsAudio = format === "audio" && audioSource !== undefined;
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);
  const helpId = useId();

  useEffect(() => () => abortRef.current?.abort(), []);

  if (!selected) return null;
  const busy = phase.kind === "downloading" || phase.kind === "converting";

  function begin(): AbortController {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ kind: "downloading", progress: 0 });
    return controller;
  }

  /** En iPhone, el menú Compartir; en el resto, la descarga directa. */
  function deliver(file: File) {
    if (os === "ios" && canShareFile(file)) {
      // Compartir necesita un toque nuevo del usuario: la descarga ya consumió el anterior.
      setPhase({ kind: "share", file });
    } else {
      saveFile(file);
      setPhase({ kind: "done" });
    }
  }

  async function start(variant: MediaVariant) {
    if (busy) return;
    const controller = begin();

    try {
      const outcome = await downloadMedia(media, item, variant.id, {
        signal: controller.signal,
        onProgress: (progress) => setPhase({ kind: "downloading", progress }),
      });

      if (outcome.kind === "blocked") {
        const opened = window.open(outcome.variant.url, "_blank");
        if (opened) opened.opener = null;
        setPhase({ kind: "blocked", variant: outcome.variant });
        return;
      }

      if (outcome.fellBack) {
        onNotice(
          `No se pudo bajar en ${variantLabel(variant)}. Se descargó en ${variantLabel(outcome.variant)}.`,
        );
      }
      deliver(outcome.file);
    } catch (error) {
      if (controller.signal.aborted) return;
      setPhase(error instanceof DownloadError ? { kind: "expired" } : { kind: "blocked", variant });
    }
  }

  async function startAudio(source: MediaVariant) {
    if (busy) return;
    const controller = begin();
    const { signal } = controller;

    try {
      const outcome = await downloadMedia(media, item, source.id, {
        signal,
        onProgress: (progress) => setPhase({ kind: "downloading", progress }),
      });
      // Sin el video no hay de dónde sacar el audio: abrirlo en otra pestaña no sirve.
      if (outcome.kind === "blocked") {
        setPhase(AUDIO_BLOCKED);
        return;
      }
      const file = await videoToMp3(outcome.file, buildAudioFilename(media, item), {
        signal,
        onProgress: (progress) => setPhase({ kind: "converting", progress }),
      });
      deliver(file);
    } catch (error) {
      if (signal.aborted) return;
      setPhase(error instanceof DownloadError ? { kind: "expired" } : audioFailure(error));
    }
  }

  async function share(file: File) {
    try {
      await navigator.share({
        files: [file],
        title: media.title || (file.type.startsWith("audio/") ? "Audio" : "Video"),
      });
      setPhase({ kind: "done" });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      saveFile(file);
      setPhase({ kind: "done" });
    }
  }

  function choose(variant: MediaVariant) {
    setChosenId(variant.id);
    qualityPreferenceStore.set({
      ...qualityPreferenceStore.getSnapshot(),
      [media.platform]: variant.quality,
    });
    if (!busy) setPhase({ kind: "idle" });
  }

  function chooseFormat(next: Format) {
    setFormat(next);
    if (!busy) setPhase({ kind: "idle" });
  }

  const progress = busy ? phase.progress : undefined;
  const percent = progress === undefined ? undefined : Math.round(progress * 100);
  // Con cuatro calidades (pasa en X) queda mejor una grilla de 2×2 que una fila de 3 y 1.
  const columns = clean.length === 4 ? 2 : Math.min(clean.length, 3);
  const help = wantsAudio ? AUDIO_HELP : HELP;

  return (
    <div className="flex flex-col gap-4">
      {audioSource !== undefined && (
        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="mb-2 text-sm font-medium">Formato</legend>
          <div className="grid grid-cols-2 gap-2">
            <ChoiceCard
              name={`format-${media.id}-${item.id}`}
              value="video"
              checked={!wantsAudio}
              onChange={() => chooseFormat("video")}
              title="Video"
              note="MP4"
            />
            <ChoiceCard
              name={`format-${media.id}-${item.id}`}
              value="audio"
              checked={wantsAudio}
              onChange={() => chooseFormat("audio")}
              title="Solo audio"
              note="MP3"
            />
          </div>
        </fieldset>
      )}

      {!wantsAudio && clean.length > 1 && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Calidad</legend>
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {clean.map((variant) => (
              <ChoiceCard
                key={variant.id}
                name={`quality-${media.id}-${item.id}`}
                value={variant.id}
                checked={variant.id === selected.id}
                onChange={() => choose(variant)}
                title={QUALITY_LABEL[variant.quality]}
                note={formatBytes(variant.size) ?? QUALITY_NOTE[variant.quality]}
              />
            ))}
          </div>
        </fieldset>
      )}

      {phase.kind === "share" ? (
        <button
          type="button"
          onClick={() => share(phase.file)}
          className="inline-flex min-h-14 items-center justify-center gap-2 rounded-[var(--radius-control)] bg-primary px-6 text-base font-semibold text-primary-fg transition hover:bg-primary-hover active:scale-[0.985]"
        >
          <ShareIcon className="size-5" />
          {phase.file.type.startsWith("audio/") ? "Guardar MP3" : "Guardar en Fotos"}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => (wantsAudio ? startAudio(audioSource) : start(selected))}
          disabled={busy}
          aria-describedby={helpId}
          className="relative isolate inline-flex min-h-14 items-center justify-center gap-2 overflow-hidden rounded-[var(--radius-control)] bg-primary px-6 text-base font-semibold text-primary-fg transition hover:bg-primary-hover active:scale-[0.985] disabled:cursor-progress"
        >
          {busy && (
            <span
              aria-hidden="true"
              className={`absolute inset-y-0 left-0 -z-10 bg-fg/15 transition-[width] duration-200 dark:bg-bg/20 ${
                percent === undefined ? "w-full animate-shimmer" : ""
              }`}
              style={percent === undefined ? undefined : { width: `${percent}%` }}
            />
          )}
          {busy ? (
            <>
              {phase.kind === "converting" ? "Pasando a MP3" : "Descargando"}
              {percent === undefined ? "…" : ` ${percent}%`}
            </>
          ) : phase.kind === "done" ? (
            <>
              <CheckIcon className="size-5" />
              Descargado · bajar de nuevo
            </>
          ) : (
            <>
              <DownloadIcon className="size-5" />
              {wantsAudio ? "Descargar MP3" : downloadLabel(media, item, platform)}
            </>
          )}
        </button>
      )}

      {phase.kind === "blocked" && (
        <div className="rounded-[var(--radius-control)] border border-border-strong bg-surface-2 p-3.5 text-sm">
          <p className="font-medium">El navegador no dejó bajarlo directo.</p>
          <p className="mt-1 text-muted">
            Lo abrimos en otra pestaña. Si no se abrió, tocá el botón y guardalo desde el
            reproductor.
          </p>
          <a
            href={phase.variant.url}
            target="_blank"
            rel="noreferrer"
            className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-[0.625rem] bg-surface px-3.5 font-medium shadow-card"
          >
            <ExternalIcon className="size-4" />
            Abrir video en otra pestaña
          </a>
        </div>
      )}

      {phase.kind === "failed" && (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3.5 text-sm"
        >
          <p className="font-medium">{phase.title}</p>
          <p className="mt-1 text-muted">{phase.hint}</p>
        </div>
      )}

      {phase.kind === "expired" && (
        <div
          role="alert"
          className="rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3.5 text-sm"
        >
          <p className="font-medium">Los links de descarga vencieron.</p>
          <p className="mt-1 text-muted">
            Pasa cuando el resultado tiene un rato. Buscalo de nuevo.
          </p>
          <button
            type="button"
            onClick={onRefresh}
            className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-[0.625rem] bg-surface px-3.5 font-medium shadow-card"
          >
            <RetryIcon className="size-4" />
            Buscar de nuevo
          </button>
        </div>
      )}

      <p id={helpId} className="text-sm text-muted">
        {os ? help[os] : help.desktop}
        {audio === "too-long" &&
          ` El MP3 está disponible para videos de hasta ${MAX_AUDIO_SECONDS / 60} minutos.`}
      </p>

      {!wantsAudio && (
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-sm">
          <a
            href={selected.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 font-medium text-muted underline-offset-4 transition hover:text-fg hover:underline"
          >
            <ExternalIcon className="size-4" />
            Abrir en otra pestaña
          </a>
          {watermarked && (
            <button
              type="button"
              onClick={() => start(watermarked)}
              disabled={busy}
              className="inline-flex min-h-11 items-center gap-1.5 font-medium text-muted underline-offset-4 transition hover:text-fg hover:underline disabled:opacity-60"
            >
              <DownloadIcon className="size-4" />
              Con marca de agua
              {watermarked.size ? (
                <span className="font-mono text-xs">· {formatBytes(watermarked.size)}</span>
              ) : null}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface ChoiceCardProps {
  name: string;
  value: string;
  checked: boolean;
  onChange(): void;
  title: string;
  note: ReactNode;
}

/** Opción de un grupo de radios con forma de tarjeta (calidad, formato). */
function ChoiceCard({ name, value, checked, onChange, title, note }: ChoiceCardProps) {
  return (
    <label
      className={`relative flex min-h-14 cursor-pointer flex-col justify-center rounded-[var(--radius-control)] border px-3.5 py-2 transition has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${
        checked ? "border-fg bg-accent-soft" : "border-border-strong bg-surface hover:border-fg/60"
      }`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="sr-only"
      />
      <span className="flex items-center justify-between gap-2 text-sm font-semibold">
        {title}
        {checked && <CheckIcon className="size-4" />}
      </span>
      <span className="font-mono text-xs text-muted">{note}</span>
    </label>
  );
}
