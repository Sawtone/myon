# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |

## Local-First Security Architecture

Myon is designed as a **local-only developer workbench**. Because it serves user-authored or AI-generated HTML prototypes alongside local developer service controls, Myon enforces defense-in-depth boundaries at the network, origin, and filesystem layers:

1. **Loopback-Only Binding**
   - Both the main control plane server (`127.0.0.1:<port>`, default `4820`) and the isolated preview server (`127.0.0.1:<preview-port>`, default `port + 1`) bind strictly to `127.0.0.1`. Myon never listens on `0.0.0.0` or external network interfaces.

2. **Preview Origin Isolation (`/vault/*` & `/live/*`)**
   - Previewed HTML prototypes and frozen snapshots are served exclusively from the dedicated preview origin (`http://127.0.0.1:<preview-port>`).
   - Requests to `/vault/*` or `/live/*` on the main origin return a `307` redirect to the preview origin.
   - The preview server does **not** mount `/api/*`, preventing scripts inside an untrusted prototype from making same-origin requests to Myon's control APIs (such as launching terminals, stopping processes, or modifying files).
   - A minimal injected script (`data-myon-key-bridge`) forwards only stage navigation keys (`Escape`, `Cmd/Ctrl+[`, `Cmd/Ctrl+]`) via `window.parent.postMessage` to the exact main origin, and the console strictly validates both `event.origin` and `event.source`.

3. **DNS Rebinding Protection (`Host` Guard)**
   - Both servers validate the `Host` header on every request and allow only loopback hostnames (`127.0.0.1`, `localhost`, `[::1]`) matching the server's bound port. Any other host header is rejected with `403 Forbidden`.

4. **Cross-Site Request Forgery (CSRF) Protection**
   - All state-changing API requests (`POST`, `PUT`, `PATCH`, `DELETE`) are checked by the CSRF guard:
     - Requests with `Sec-Fetch-Site: cross-site` are rejected (`403`).
     - Browser requests with `Origin` or `Referer` must match the main loopback origin (or an explicitly configured `MYON_DEV_ORIGINS` entry). Any origin matching the preview origin is always excluded.
     - Local CLI tools and AI agent scripts that omit browser `Origin`, `Referer`, and `Sec-Fetch-Site` headers remain supported.

5. **Filesystem & Symlink Confinement**
   - Static file serving resolves canonical paths with `realpath`, opens files with `O_NOFOLLOW`, verifies inode/device identity, rejects NUL bytes and `..` traversal, and denies any symlink escape outside the configured Vault directory or enabled WatchRoots.

6. **Upload Circuit Breakers**
   - `/api/artifacts/upload` enforces strict payload limits (`500` files max, `20 MB` per file max, `50 MB` total max) and returns `413 Payload Too Large` when exceeded.
   - Uploaded paths are checked against traversal, drive/absolute prefixes, NUL bytes, and symlinked target folders, with atomic rollback on write or registration failure.

7. **Safe External URLs & Process Controls**
   - `/api/os/open-url` strictly permits well-formed `http:` and `https:` URLs without control characters.
   - Process termination avoids Myon's own ancestor/process lineage and excludes OS system processes from batch cleanup.

## Reporting a Vulnerability

If you discover a security vulnerability in Myon, **please do not open a public GitHub issue**.

Instead, please report it privately using **GitHub Security Advisories** ("Report a vulnerability" in the repository's **Security** tab), and include:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Your operating system, Node.js version, and Myon version (`myon --version`).
- Any suggested fix or mitigation, if you have one.

We aim to acknowledge reports within **3 business days** and coordinate a fix and disclosure timeline with you.
