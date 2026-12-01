import { describe, expect, it } from "vitest";
import type { MediaItem, MediaResult, MediaVariant } from "@/core/types";
import {
  audioAvailability,
  audioSourceVariant,
  buildAudioFilename,
  MAX_AUDIO_SECONDS,
} from "./audio";

const variant = (
  id: string,
  quality: MediaVariant["quality"],
  watermark = false,
): MediaVariant => ({
  id,
  quality,
  watermark,
  url: `https://cdn.example/${id}.mp4`,
  mimeType: "video/mp4",
});

const item = (variants: MediaVariant[], extra: Partial<MediaItem> = {}): MediaItem => ({
  id: "1",
  variants,
  ...extra,
});

describe("audioAvailability", () => {
  it("permite el MP3 si no se sabe nada del audio ni de la duración", () => {
    expect(audioAvailability(item([variant("sd", "sd")]))).toBe("ok");
  });

  it("no lo permite si el proveedor sabe que no hay audio (GIF, reel sin sonido)", () => {
    expect(audioAvailability(item([variant("sd", "sd")], { hasAudio: false }))).toBe("no-audio");
  });

  it("pone un tope a la duración", () => {
    const at = (durationSeconds: number) =>
      audioAvailability(item([variant("sd", "sd")], { hasAudio: true, durationSeconds }));
    expect(at(MAX_AUDIO_SECONDS)).toBe("ok");
    expect(at(MAX_AUDIO_SECONDS + 1)).toBe("too-long");
  });
});

describe("audioSourceVariant", () => {
  it("usa la más liviana desde HD para arriba (en X el audio mejora hasta HD)", () => {
    const picked = audioSourceVariant(
      item([
        variant("fhd", "fhd"),
        variant("low", "low"),
        variant("hd", "hd"),
        variant("sd", "sd"),
      ]),
    );
    expect(picked?.id).toBe("hd");
  });

  it("si no hay HD, la mejor que haya, y nunca una con marca de agua", () => {
    const picked = audioSourceVariant(
      item([variant("low", "low"), variant("sd", "sd"), variant("hd-wm", "hd", true)]),
    );
    expect(picked?.id).toBe("sd");
  });

  it("cae en la marca de agua solo si no hay otra", () => {
    expect(audioSourceVariant(item([variant("sd-wm", "sd", true)]))).toBeUndefined();
  });
});

describe("buildAudioFilename", () => {
  const media: MediaResult = {
    platform: "x",
    provider: "fxtwitter",
    id: "1577719286659006464",
    sourceUrl: "https://x.com/UltimaShadowX/status/1577719286659006464",
    author: { username: "UltimaShadowX" },
    title: "",
    items: [item([variant("hd", "hd")], { id: "a" }), item([variant("hd", "hd")], { id: "b" })],
  };

  it("arma el nombre como el del video, sin calidad y con .mp3", () => {
    expect(buildAudioFilename(media, media.items[1]!)).toBe(
      "x-ultimashadowx-1577719286659006464-2.mp3",
    );
  });
});
