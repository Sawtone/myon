import type { CustomColorSlot, TrackColor } from "@myon/shared";
import type { TranslationKey } from "../i18n";

export interface ResolvedColor {
  id: TrackColor;
  cssColor: string;
  custom: boolean;
  labelKey?: TranslationKey;
  fallbackLabel?: string;
}

export interface ExtendedColorPreset {
  hex: string;
  labelKey: TranslationKey;
}

export const PRESET_COLORS: (ResolvedColor & { labelKey: TranslationKey })[] = [
  { id: "blue", cssColor: "var(--track-blue)", custom: false, labelKey: "vault.color.name.blue" },
  { id: "amber", cssColor: "var(--track-amber)", custom: false, labelKey: "vault.color.name.amber" },
  { id: "green", cssColor: "var(--track-green)", custom: false, labelKey: "vault.color.name.green" },
  { id: "purple", cssColor: "var(--track-purple)", custom: false, labelKey: "vault.color.name.purple" },
  { id: "rose", cssColor: "var(--track-rose)", custom: false, labelKey: "vault.color.name.rose" },
];

export const EXTENDED_COLOR_PRESETS: ExtendedColorPreset[] = [
  { hex: "#e05d44", labelKey: "vault.color.name.coral" },
  { hex: "#d97706", labelKey: "vault.color.name.tangerine" },
  { hex: "#ca8a04", labelKey: "vault.color.name.ochre" },
  { hex: "#65a30d", labelKey: "vault.color.name.moss" },
  { hex: "#0d9488", labelKey: "vault.color.name.teal" },
  { hex: "#0284c7", labelKey: "vault.color.name.sky" },
  { hex: "#4f46e5", labelKey: "vault.color.name.indigo" },
  { hex: "#9333ea", labelKey: "vault.color.name.orchid" },
  { hex: "#db2777", labelKey: "vault.color.name.berry" },
  { hex: "#be123c", labelKey: "vault.color.name.crimson" },
  { hex: "#8c6239", labelKey: "vault.color.name.umber" },
  { hex: "#64748b", labelKey: "vault.color.name.slate" },
];

type Oklab = [number, number, number];

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexToOklab(rawHex: string): Oklab | null {
  const m = /^#([0-9a-f]{6})$/i.exec(rawHex.trim());
  if (!m) return null;
  const r = srgbToLinear(parseInt(m[1].slice(0, 2), 16) / 255);
  const g = srgbToLinear(parseInt(m[1].slice(2, 4), 16) / 255);
  const b = srgbToLinear(parseInt(m[1].slice(4, 6), 16) / 255);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mVal = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return [
    0.2104542553 * l + 0.793617785 * mVal - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * mVal + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * mVal - 0.808675766 * s,
  ];
}

function oklabDistSq(a: Oklab, b: Oklab): number {
  const dL = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  // Emphasize chromatic components slightly so muted tones stay distinct from vivid hues.
  return dL * dL + 1.35 * (da * da + db * db);
}

const EXTRA_COLOR_ANCHORS: ExtendedColorPreset[] = [
  { hex: "#8a85a8", labelKey: "vault.color.name.mistViolet" },
  { hex: "#6b84a3", labelKey: "vault.color.name.steelBlue" },
  { hex: "#7c9885", labelKey: "vault.color.name.sage" },
  { hex: "#5ec2a4", labelKey: "vault.color.name.mint" },
  { hex: "#e598a8", labelKey: "vault.color.name.blush" },
  { hex: "#e6b88a", labelKey: "vault.color.name.apricot" },
  { hex: "#a84a3a", labelKey: "vault.color.name.brick" },
  { hex: "#a8b0bd", labelKey: "vault.color.name.silver" },
  { hex: "#3f4552", labelKey: "vault.color.name.charcoal" },
];

const PERCEPTUAL_ANCHORS: { hex: string; labelKey: TranslationKey; lab: Oklab }[] = [
  ...EXTENDED_COLOR_PRESETS,
  ...EXTRA_COLOR_ANCHORS,
].map((entry) => ({ ...entry, lab: hexToOklab(entry.hex)! }));

export function getAllColorSlots(customColors: CustomColorSlot[]): ResolvedColor[] {
  const used = new Set<TranslationKey>(PRESET_COLORS.map((c) => c.labelKey));
  const resolvedCustom: ResolvedColor[] = customColors.map((c) => {
    const normalized = c.hex.trim().toLowerCase();
    const exact = PERCEPTUAL_ANCHORS.find((a) => a.hex === normalized);
    if (exact && !used.has(exact.labelKey)) {
      used.add(exact.labelKey);
      return { id: c.id, cssColor: c.hex, custom: true, labelKey: exact.labelKey };
    }

    const targetLab = hexToOklab(normalized);
    if (targetLab) {
      let best: { labelKey: TranslationKey; dist: number } | null = null;
      for (const anchor of PERCEPTUAL_ANCHORS) {
        if (used.has(anchor.labelKey)) continue;
        const dist = oklabDistSq(targetLab, anchor.lab);
        if (!best || dist < best.dist) best = { labelKey: anchor.labelKey, dist };
      }
      if (best) {
        used.add(best.labelKey);
        return { id: c.id, cssColor: c.hex, custom: true, labelKey: best.labelKey };
      }
    }

    return { id: c.id, cssColor: c.hex, custom: true, fallbackLabel: c.hex.toUpperCase() };
  });

  return [...PRESET_COLORS, ...resolvedCustom];
}

export function resolveColorCss(
  colorId: TrackColor | undefined,
  customColors: CustomColorSlot[]
): string | undefined {
  if (!colorId) return undefined;
  const preset = PRESET_COLORS.find((c) => c.id === colorId);
  if (preset) return preset.cssColor;
  const custom = customColors.find((c) => c.id === colorId);
  return custom?.hex;
}
