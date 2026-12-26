# Speedy Reference Web App

This directory contains the standalone reference UI extracted from `public/`.
It dogfoods the public **`/v1`** REST API and Socket.IO realtime rail exactly the same way a third-party chat provider app (App A, App B) would.

## Running Headless vs. Bundled

- By default (`SERVE_REFERENCE_APP=true`), the Speedy core server serves this folder at `/` for convenience and demos.
- For pure API / SaaS deployments where providers host their own UIs, set `SERVE_REFERENCE_APP=false`.
- You can also host this directory on any static CDN (Cloudflare Pages, Vercel, Netlify, S3) by adding its origin to the provider's `allowedOrigins` list in the Developer Portal or Admin API.
