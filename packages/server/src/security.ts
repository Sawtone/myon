import type { MiddlewareHandler } from "hono";

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

interface ParsedHost {
  hostname: string;
  port?: number;
}

function parseLoopbackHost(raw: string): ParsedHost | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f/@\\?#]/.test(trimmed)) {
    return null;
  }

  let hostname: string;
  let portPart: string | undefined;

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return null;
    hostname = trimmed.slice(0, closeIdx + 1).toLowerCase();
    const rest = trimmed.slice(closeIdx + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(":")) return null;
      portPart = rest.slice(1);
    }
  } else {
    const firstColon = trimmed.indexOf(":");
    if (firstColon !== -1) {
      if (trimmed.indexOf(":", firstColon + 1) !== -1) return null;
      hostname = trimmed.slice(0, firstColon).toLowerCase();
      portPart = trimmed.slice(firstColon + 1);
    } else {
      hostname = trimmed.toLowerCase();
    }
  }

  if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) {
    return null;
  }

  if (portPart !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(portPart)) return null;
    const port = Number(portPart);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname, port };
  }

  return { hostname };
}

function parseHttpUrl(raw: string): URL | null {
  if (!/^https?:\/\//i.test(raw) || CONTROL_CHAR_RE.test(raw) || raw !== raw.trim()) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function parseHttpOrigin(raw: string): string | null {
  if (!/^https?:\/\/[^\s/@\\?#*]+$/i.test(raw) || raw.endsWith(":")) return null;
  const url = parseHttpUrl(raw);
  return url && !url.hostname.includes("*") && url.port !== "0" ? url.origin : null;
}

/**
 * Guards against DNS rebinding by allowing only loopback Host headers
 * (`127.0.0.1`, `localhost`, `[::1]`) and optionally restricting ports (implicit HTTP port 80).
 */
export function createHostGuard(allowedPorts?: number[]): MiddlewareHandler {
  const allowedPortSet = allowedPorts
    ? new Set(allowedPorts.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535))
    : null;

  return async (c, next) => {
    const headerHost = c.req.header("host");
    let rawHost: string | null = null;

    if (headerHost !== undefined) {
      rawHost = headerHost;
    } else {
      try {
        rawHost = new URL(c.req.url).host;
      } catch {
        rawHost = null;
      }
    }

    if (rawHost === null) {
      return c.json({ error: "Forbidden host" }, 403);
    }

    const parsed = parseLoopbackHost(rawHost);
    if (!parsed) {
      return c.json({ error: "Forbidden host" }, 403);
    }

    if (allowedPortSet && !allowedPortSet.has(parsed.port ?? 80)) {
      return c.json({ error: "Forbidden host" }, 403);
    }

    await next();
  };
}

/**
 * Guards state-changing requests against cross-site / cross-origin CSRF attacks
 * while preserving compatibility with local CLI scripts that omit browser headers.
 */
export function createCsrfGuard(allowedOrigins: string[]): MiddlewareHandler {
  const allowedOriginSet = new Set<string>();
  for (const origin of allowedOrigins) {
    const normalized = parseHttpOrigin(origin.trim().replace(/\/+$/, ""));
    if (normalized) allowedOriginSet.add(normalized);
  }

  return async (c, next) => {
    if (SAFE_HTTP_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const secFetchSite = c.req.header("sec-fetch-site")?.trim().toLowerCase();
    if (secFetchSite === "cross-site") {
      return c.json({ error: "Cross-origin request blocked" }, 403);
    }

    const originHeader = c.req.header("origin");
    if (originHeader !== undefined) {
      const normalizedOrigin = parseHttpOrigin(originHeader);
      if (!normalizedOrigin || !allowedOriginSet.has(normalizedOrigin)) {
        return c.json({ error: "Cross-origin request blocked" }, 403);
      }
      await next();
      return;
    }

    const refererHeader = c.req.header("referer");
    if (refererHeader !== undefined) {
      const refererOrigin = parseHttpUrl(refererHeader)?.origin;
      if (!refererOrigin || !allowedOriginSet.has(refererOrigin)) {
        return c.json({ error: "Cross-origin request blocked" }, 403);
      }
      await next();
      return;
    }

    // No Origin or Referer: allow local CLI scripts (no Sec-Fetch-Site) and same-origin requests.
    // Block browser-sent cross-port/same-site or unexpected Sec-Fetch-Site values without Origin/Referer.
    if (secFetchSite !== undefined && secFetchSite !== "" && secFetchSite !== "same-origin") {
      return c.json({ error: "Cross-origin request blocked" }, 403);
    }

    await next();
  };
}

/**
 * Returns true only for well-formed `http:` or `https:` URLs without control characters.
 */
export function isSafeHttpUrl(raw: string): boolean {
  return typeof raw === "string" && parseHttpUrl(raw) !== null;
}

/**
 * Builds a minimal self-contained `<script>` tag injected into isolated preview HTML pages
 * to forward stage navigation hotkeys (`Escape`, `Cmd/Ctrl+[`, `Cmd/Ctrl+]`) to the main console.
 */
export function buildPreviewKeyBridgeScript(mainOrigin: string | string[]): string {
  const origins = Array.isArray(mainOrigin) ? mainOrigin : [mainOrigin];
  if (!origins.length) throw new Error("Missing mainOrigin for preview key bridge");
  const targets = Array.from(origins, (raw, index) => {
    const origin = typeof raw === "string" && parseHttpOrigin(raw);
    // Only explicitly configured dev origins may extend the local console fallback.
    if (!origin || !origin.startsWith("http://") || (index === 0 && !parseLoopbackHost(raw.slice("http://".length)))) {
      throw new Error("Invalid mainOrigin for preview key bridge");
    }
    return origin;
  });

  const scriptBody = [
    "(function(){",
    "if(window.parent===window)return;",
    `var allowed=${JSON.stringify([...new Set(targets)])},targetOrigin=allowed[0];`,
    "try{var origin=new URL(document.referrer).origin;",
    "if(allowed.includes(origin))targetOrigin=origin;}catch{}",
    'window.addEventListener("keydown",function(e){',
    "var t=e.target;",
    "if(t&&t.nodeType===3)t=t.parentElement;",
    'if(t){var tag=typeof t.tagName==="string"?t.tagName.toUpperCase():"";',
    'if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT"||t.isContentEditable)return;}',
    "var metaOrCtrl=Boolean(e.metaKey||e.ctrlKey);",
    'if(e.key==="Escape"){',
    'window.parent.postMessage({type:"myon:stage-key",key:"Escape",metaOrCtrl:metaOrCtrl},targetOrigin);',
    "return;",
    "}",
    'if(metaOrCtrl&&(e.key==="["||e.key==="]")){',
    "e.preventDefault();",
    'window.parent.postMessage({type:"myon:stage-key",key:e.key,metaOrCtrl:true},targetOrigin);',
    "}",
    "});",
    "})();",
  ].join("");

  return `<script data-myon-key-bridge>${scriptBody}</script>`;
}
