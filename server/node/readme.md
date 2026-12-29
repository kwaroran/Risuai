# Risuai Node Server

> Warning: Node server may be deprecated in future versions, replaced with [Hono](https://hono.dev/) based server which could run in multiple environments including nodejs, deno, and serverless platforms such as Cloudflare Workers, Vercel Edge Functions, etc.

This is the Node.js server for Risuai, for self-hosting purposes, who want to run Risuai on their own server remotely, without using official server for privacy or other reasons.

## Running behind a reverse proxy

Set `TRUST_PROXY` when the server runs behind Nginx, Caddy, Cloudflare Tunnel or a similar proxy. Use the number of proxies in front of the server, usually `1`:

```bash
TRUST_PROXY=1 pnpm runserver
```

Without it, the server sees every visitor under the proxy's IP address. Failed logins are limited to 10 per IP address in 15 minutes, so 10 wrong passwords from anyone would then block new logins for everyone until the 15 minutes are over. Devices that are already logged in are not affected.

Do not set it when the server is reachable without a proxy: visitors could then fake their IP address and avoid the limit.
