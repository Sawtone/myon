import type { Project } from "@myon/shared";
import type { TranslationKey } from "../i18n";

export interface ProjectThemePreset {
  id: string;
  labelKey: TranslationKey;
  color: string;
  tintLight: string;
  tintDark: string;
  glow: string;
}

export const PROJECT_THEMES: ProjectThemePreset[] = [
  { id: "cobalt", labelKey: "project.theme.cobalt", color: "#2a54c9", tintLight: "#f2f5fc", tintDark: "#191e2b", glow: "rgba(42, 84, 201, 0.10)" },
  { id: "sky", labelKey: "project.theme.sky", color: "#0284c7", tintLight: "#f0f7fc", tintDark: "#15212c", glow: "rgba(2, 132, 199, 0.10)" },
  { id: "teal", labelKey: "project.theme.teal", color: "#1c717a", tintLight: "#f1f7f8", tintDark: "#172225", glow: "rgba(28, 113, 122, 0.10)" },
  { id: "emerald", labelKey: "project.theme.emerald", color: "#168052", tintLight: "#f1f8f4", tintDark: "#17231e", glow: "rgba(22, 128, 82, 0.10)" },
  { id: "moss", labelKey: "project.theme.moss", color: "#4d8b31", tintLight: "#f3f8f0", tintDark: "#1b2317", glow: "rgba(77, 139, 49, 0.10)" },
  { id: "amber", labelKey: "project.theme.amber", color: "#b66316", tintLight: "#fbf6f0", tintDark: "#241e17", glow: "rgba(182, 99, 22, 0.10)" },
  { id: "coral", labelKey: "project.theme.coral", color: "#d6543d", tintLight: "#fcf3f1", tintDark: "#271b19", glow: "rgba(214, 84, 61, 0.10)" },
  { id: "rose", labelKey: "project.theme.rose", color: "#b83b5e", tintLight: "#fcf2f5", tintDark: "#27191f", glow: "rgba(184, 59, 94, 0.10)" },
  { id: "orchid", labelKey: "project.theme.orchid", color: "#9333ea", tintLight: "#f8f2fd", tintDark: "#23192b", glow: "rgba(147, 51, 234, 0.10)" },
  { id: "violet", labelKey: "project.theme.violet", color: "#6b48c4", tintLight: "#f5f3fc", tintDark: "#1f1b2b", glow: "rgba(107, 72, 196, 0.10)" },
  { id: "umber", labelKey: "project.theme.umber", color: "#8c5e3c", tintLight: "#f9f5f2", tintDark: "#221d19", glow: "rgba(140, 94, 60, 0.10)" },
  { id: "slate", labelKey: "project.theme.slate", color: "#43516b", tintLight: "#f3f5f8", tintDark: "#1b1f27", glow: "rgba(67, 81, 107, 0.10)" },
];

export const PROJECT_ICON_LIST = [
  { id: "layers", labelKey: "project.icon.layers" },
  { id: "sparkles", labelKey: "project.icon.sparkles" },
  { id: "compass", labelKey: "project.icon.compass" },
  { id: "cube", labelKey: "project.icon.cube" },
  { id: "layout", labelKey: "project.icon.layout" },
  { id: "terminal", labelKey: "project.icon.terminal" },
  { id: "code", labelKey: "project.icon.code" },
  { id: "cpu", labelKey: "project.icon.cpu" },
  { id: "database", labelKey: "project.icon.database" },
  { id: "book", labelKey: "project.icon.book" },
  { id: "bolt", labelKey: "project.icon.bolt" },
  { id: "globe", labelKey: "project.icon.globe" },
  { id: "smartphone", labelKey: "project.icon.smartphone" },
  { id: "message", labelKey: "project.icon.message" },
  { id: "chart", labelKey: "project.icon.chart" },
  { id: "palette", labelKey: "project.icon.palette" },
  { id: "flask", labelKey: "project.icon.flask" },
  { id: "folder", labelKey: "project.icon.folder" },
  { id: "rocket", labelKey: "project.icon.rocket" },
  { id: "shield", labelKey: "project.icon.shield" },
  { id: "letter", labelKey: "project.icon.letter" },
] as const satisfies readonly { id: string; labelKey: TranslationKey }[];

export type ProjectIconId = (typeof PROJECT_ICON_LIST)[number]["id"];

function hashProjectKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h;
}

export function resolveProjectIcon(project?: Pick<Project, "id" | "icon"> | null): ProjectIconId {
  if (project?.icon && PROJECT_ICON_LIST.some((i) => i.id === project.icon)) {
    return project.icon as ProjectIconId;
  }
  const autoPool = PROJECT_ICON_LIST.filter((i) => i.id !== "letter");
  const idx = hashProjectKey((project?.id || "project") + ":icon") % autoPool.length;
  return autoPool[idx].id;
}

export function ProjectIconGlyph({ icon, name, size = 11 }: { icon: ProjectIconId; name: string; size?: number }) {
  if (icon === "letter") {
    return <span className="proj-badge-letter">{(name.trim()[0] || "P").toUpperCase()}</span>;
  }
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.55,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (icon) {
    case "layers":
      return (
        <svg {...common}>
          <path d="M8 2.4L2.5 5.4 8 8.4l5.5-3L8 2.4z" />
          <path d="M2.5 8.6L8 11.6l5.5-3" />
          <path d="M2.5 11.4L8 14.4l5.5-3" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...common}>
          <path d="M8 2.2l1.2 3.3 3.3 1.2-3.3 1.2L8 11.2 6.8 7.9 3.5 6.7l3.3-1.2L8 2.2z" />
          <path d="M12.6 10.6l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5.5-1.4z" />
        </svg>
      );
    case "compass":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.6" />
          <polygon points="10.4,5.6 9.1,9.1 5.6,10.4 6.9,6.9" />
        </svg>
      );
    case "cube":
      return (
        <svg {...common}>
          <path d="M8 2.2l5 2.8v6L8 13.8 3 11V5l5-2.8z" />
          <path d="M3 5l5 2.8L13 5M8 7.8v6" />
        </svg>
      );
    case "layout":
      return (
        <svg {...common}>
          <rect x="2.4" y="2.6" width="11.2" height="10.8" rx="2" />
          <path d="M2.4 6.2h11.2M6.8 6.2v7.2" />
        </svg>
      );
    case "terminal":
      return (
        <svg {...common}>
          <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2" />
          <path d="M5 6.4l2 1.7-2 1.7M8.4 10h2.8" />
        </svg>
      );
    case "code":
      return (
        <svg {...common}>
          <path d="M5.4 4.8 2.4 8l3 3.2M10.6 4.8 13.6 8l-3 3.2M9 3.4 7 12.6" />
        </svg>
      );
    case "cpu":
      return (
        <svg {...common}>
          <rect x="4.5" y="4.5" width="7" height="7" rx="1.3" />
          <path d="M6.4 2.3v2.2M9.6 2.3v2.2M6.4 11.5v2.2M9.6 11.5v2.2M2.3 6.4h2.2M2.3 9.6h2.2M11.5 6.4h2.2M11.5 9.6h2.2" />
        </svg>
      );
    case "database":
      return (
        <svg {...common}>
          <ellipse cx="8" cy="4.2" rx="4.6" ry="1.8" />
          <path d="M3.4 4.2v7.6c0 1 2.1 1.8 4.6 1.8s4.6-.8 4.6-1.8V4.2" />
          <path d="M3.4 8c0 1 2.1 1.8 4.6 1.8s4.6-.8 4.6-1.8" />
        </svg>
      );
    case "book":
      return (
        <svg {...common}>
          <path d="M3 3.2h4.2a1.8 1.8 0 0 1 1.8 1.8v8.2a1.4 1.4 0 0 0-1.4-1.4H3V3.2z" />
          <path d="M13 3.2H8.8A1.8 1.8 0 0 0 7 5v8.2a1.4 1.4 0 0 1 1.4-1.4H13V3.2z" />
        </svg>
      );
    case "bolt":
      return (
        <svg {...common}>
          <path d="M9 2L4.2 8.8h3.7L7 14l4.8-6.8H8.1L9 2z" />
        </svg>
      );
    case "globe":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M2.8 8h10.4M8 2.5c1.8 1.6 2.5 3.5 2.5 5.5S9.8 11.9 8 13.5C6.2 11.9 5.5 10 5.5 8S6.2 4.1 8 2.5z" />
        </svg>
      );
    case "smartphone":
      return (
        <svg {...common}>
          <rect x="4.6" y="2.2" width="6.8" height="11.6" rx="1.6" />
          <path d="M7.2 11.4h1.6" />
        </svg>
      );
    case "message":
      return (
        <svg {...common}>
          <path d="M3.2 4.2A1.8 1.8 0 0 1 5 2.4h6a1.8 1.8 0 0 1 1.8 1.8v5a1.8 1.8 0 0 1-1.8 1.8H6.4L3.2 13.4V4.2z" />
        </svg>
      );
    case "chart":
      return (
        <svg {...common}>
          <path d="M3 12.8h10M4.5 10.4V8M8 10.4V4.8M11.5 10.4V6.6" />
        </svg>
      );
    case "palette":
      return (
        <svg {...common}>
          <path d="M8 2.5a5.5 5.5 0 1 0 0 11h.8a1.4 1.4 0 0 0 .9-2.4 1.1 1.1 0 0 1 .7-1.9h1.3A1.8 1.8 0 0 0 13.5 7.4 5 5 0 0 0 8 2.5z" />
          <circle cx="5.6" cy="7.2" r=".7" fill="currentColor" stroke="none" />
          <circle cx="8" cy="5.5" r=".7" fill="currentColor" stroke="none" />
          <circle cx="10.4" cy="6.8" r=".7" fill="currentColor" stroke="none" />
        </svg>
      );
    case "folder":
      return (
        <svg {...common}>
          <path d="M2.4 4.6A1.4 1.4 0 0 1 3.8 3.2h2.7l1.3 1.5h4.4a1.4 1.4 0 0 1 1.4 1.4v5.3a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z" />
        </svg>
      );
    case "rocket":
      return (
        <svg {...common}>
          <path d="M8.5 11.2 4.8 7.5c1.5-2.8 4.4-4.7 8.4-4.7 0 4-1.9 6.9-4.7 8.4z" />
          <path d="M5.6 8.3 3.4 9.2l1.8 1.8M7.7 10.4l-.9 2.2 1.8-1.8M3.2 12.8l1.6-1.6" />
          <circle cx="9.8" cy="6.2" r=".7" fill="currentColor" stroke="none" />
        </svg>
      );
    case "shield":
      return (
        <svg {...common}>
          <path d="M8 2.3 12.8 4v3.8c0 3-2 4.9-4.8 5.9-2.8-1-4.8-2.9-4.8-5.9V4L8 2.3z" />
        </svg>
      );
    case "flask":
    default:
      return (
        <svg {...common}>
          <path d="M6.2 2.5h3.6M6.8 2.5v3.6l-3.4 5.5a1.3 1.3 0 0 0 1.1 1.9h7a1.3 1.3 0 0 0 1.1-1.9L9.2 6.1V2.5" />
          <path d="M5.2 9.8h5.6" />
        </svg>
      );
  }
}

export function ProjectMark({
  project,
  fallbackName = "P",
  size = "sm",
}: {
  project?: Pick<Project, "id" | "name" | "color" | "icon"> | null;
  fallbackName?: string;
  size?: "sm" | "md";
}) {
  const icon = resolveProjectIcon(project);
  const name = project?.name || fallbackName;
  const color = project?.color || "var(--muted)";
  return (
    <span
      className={`proj-badge ${size === "md" ? "proj-badge-md" : ""}`}
      style={{ "--proj-color": color } as React.CSSProperties}
      aria-hidden="true"
    >
      <ProjectIconGlyph icon={icon} name={name} size={size === "md" ? 14 : 11} />
    </span>
  );
}
