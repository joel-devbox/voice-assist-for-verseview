# Security Policy — Voice Assist for VerseVIEW

## Security Design
- **Loopback-only server:** The local HTTP/SSE server binds strictly to `127.0.0.1` (never `0.0.0.0`) and never sends `Access-Control-Allow-Origin` headers.
- **DNS-rebinding & CSRF protection:** Every HTTP request validates the `Host` header (`127.0.0.1:<port>` or `localhost:<port>`). Every state-changing `POST` request validates both `Origin` and a per-session random `X-VV-Session-Token`.
- **Path-injection protection:** Export endpoints (`/api/export`, `/api/export-logs`) reject any client-supplied path/directory/filename and write strictly to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\` with server-generated names.
- **Verified downloads:** The self-contained installer bundles SHA-256-verified portable Node.js, embedded Python, and hash-checked wheels (`pip --require-hashes`). Offline ONNX speech models are SHA-256-verified before extraction.
- **Least privilege:** Per-user Windows installer (`PrivilegesRequired=lowest`) — no administrator rights, no Windows services, no startup registry keys.

## Reporting a Vulnerability
If you discover a security vulnerability, please **do not** open a public issue. Instead, report it privately via **GitHub Security Advisories** ("Report a vulnerability" on the repository Security tab) or contact the maintainer (`joel-devbox`) directly.
