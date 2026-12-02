# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| latest  | :white_check_mark: |

## Reporting a Vulnerability

If you discover a security vulnerability in Ambora, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Email the maintainers with a description of the vulnerability
3. Include steps to reproduce if possible
4. Allow reasonable time for a fix before public disclosure

## Security Considerations (Ambora Personal)

Ambora Personal runs a local Express + WebSocket server on the host machine to serve the packaged desktop renderer (`/desktop/`) and the host browser remote interface (`/`). Key security safeguards:

- **Loopback-only binding**: Both packaged production (`127.0.0.1:3000–3009`) and development (`127.0.0.1:3100–3109`) servers bind strictly to IPv4 loopback. LAN/phone/tablet remote access is intentionally deferred until dedicated LAN pairing/authentication security is designed.
- **DNS rebinding & CSWSH protection**: HTTP requests validate the `Host` header against approved loopback authorities matching the actual bound port (`127.0.0.1:<port>` or `localhost:<port>`). WebSocket upgrades additionally require the exact `/` endpoint and an exact same-origin browser `Origin` header (`http://<validated-host>`), rejecting missing, opaque (`null`), malformed, foreign, or mismatched origins before completing the handshake. Forwarded headers (`X-Forwarded-Host`, `Forwarded`, etc.) are never trusted.
- **Separate CSP policies**: The browser remote receives a restrictive Content-Security-Policy (`default-src 'none'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `connect-src 'self' ws://<host>`, `frame-ancestors 'none'`) plus `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`, kept strictly separate from the desktop renderer's `/desktop/` policy (which permits YouTube embedding and `local-audio://`).
- **Connection & protocol bounds**: WebSocket connections enforce concurrent client limits, payload size bounds, per-connection message rate limits, ping/pong heartbeats for stale sockets, outbound buffer limits, strict command allowlist validation, and sanitized campaign state DTOs (absolute filesystem paths and media tokens are never exposed).
- **Desktop Electron hardening**: Renderer sandboxing (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`), least-privilege preload bridge (`window.api`), exact-origin `local-audio://` `initiatorOrigin` validation, strict window navigation/popup/permission guards, IPC sender/frame verification, isolated `%APPDATA%/ambora-personal` and `%APPDATA%/ambora-dev` profiles, and disabled automatic upstream updates.
- **Local storage & network**: Campaign data is stored locally as JSON files in the isolated user data directory. No data is transmitted over the internet except optional YouTube playback/metadata requests when YouTube tracks are used. No sensitive credentials or tokens are stored by the application.
