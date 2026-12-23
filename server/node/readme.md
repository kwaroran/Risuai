# Risuai Node Server

> Warning: Node server may be deprecated in future versions, replaced with [Hono](https://hono.dev/) based server which could run in multiple environments including nodejs, deno, and serverless platforms such as Cloudflare Workers, Vercel Edge Functions, etc.

This is the Node.js server for Risuai, for self-hosting purposes, who want to run Risuai on their own server remotely, without using official server for privacy or other reasons.

## Options

Options are set as environment variables, for example `RISU_HOST=127.0.0.1 pnpm runserver`. Numbers in the `RISU_` options must be written in digits only: with a value like `500mb`, the server prints an error and does not start.

Network:

- `PORT` (default `6001`): port to listen on.
- `RISU_HOST` (default: all addresses): address to listen on. With `127.0.0.1`, only the same machine can connect.
- `TRUST_PROXY` (default: off): see [Running behind a reverse proxy](#running-behind-a-reverse-proxy).

Saving:

- `RISU_MAX_WRITE_BYTES` (default `104857600`, 100 MiB): largest file that can be saved.
- `RISU_ATOMIC_WRITE` (default `true`): with `false` or the flag `--no-atomic-write`, saving needs less free disk space but more memory, and a crash while saving can damage the file.
- `RISU_WRITE_FLUSH` (default `true`): with `false` or the flag `--no-write-flush`, many small files are saved faster on slow disks, but a power failure can lose the newest ones.

Work done at the same time. Requests above a limit wait for their turn, and get a 503 error if the queue is full or the wait is too long:

- `RISU_MAX_CONCURRENT_READS` (default `64`): files read at the same time.
- `RISU_MAX_CONCURRENT_WRITES` (default `16`): files saved or deleted at the same time.
- `RISU_MAX_QUEUED_STORAGE_OPS` (default `512`): reads that can wait, and separately writes that can wait.
- `RISU_STORAGE_QUEUE_TIMEOUT_MS` (default `60000`): longest wait for a read or write, in milliseconds.
- `RISU_MAX_CONCURRENT_HUB_POSTS` (default `4`): uploads to the Risuai hub (account sync) at the same time. Each one can use about 4 times its size in memory. Up to 32 more can wait.
- `RISU_HUB_QUEUE_TIMEOUT_MS` (default `600000`): longest wait for such an upload, in milliseconds.

Requests per IP address:

- `RISU_AUTH_FAIL_MAX` (default `30`): requests with an invalid login within `RISU_AUTH_FAIL_WINDOW_MS` (default `60000`) before the address is blocked for `RISU_AUTH_FAIL_BLOCK_MS` (default `300000`). Devices that are already logged in are not affected.
- `RISU_AUTH_CHECK_RATE_LIMIT` (default `120`): login checks per minute from devices that are not logged in.
- `RISU_CRYPTO_RATE_LIMIT` (default `60`): requests per minute to `/api/crypto`, which is used when a password is entered.
- `RISU_PROXY_RATE_LIMIT` (default `2000`): requests per minute to `/proxy`, `/proxy2` and `/proxy-stream-jobs`.
- `RISU_HUB_PROXY_RATE_LIMIT` (default `2000`): requests per minute to `/hub-proxy`.

## Running behind a reverse proxy

Set `TRUST_PROXY` when the server runs behind Nginx, Caddy, Cloudflare Tunnel or a similar proxy. Use the number of proxies in front of the server, usually `1`:

```bash
TRUST_PROXY=1 pnpm runserver
```

Without it, the server sees every visitor under the proxy's IP address. Login attempts are limited per IP address, so 10 wrong passwords from anyone would then block new logins for everyone for 15 minutes. Devices that are already logged in are not affected.

Do not set it when the server is reachable without a proxy: visitors could then fake their IP address and avoid the limits.

## Going back to an older version

The server keeps the password in `save/__password`. At the first password login after an update, a file from an older version is converted to a stronger format and then starts with `scrypt$`. Older versions cannot read this format: devices that are already logged in keep working, but every new login fails with "Password incorrect", even with the right password.

Keep a copy of `save/__password` before you update, and put it back before you start the older version again. Without a copy, stop the server, delete `save/__password`, start the older version, and set the password again as on the first start.
