# Deploying Speedy 2.0

## 1. Quick Local Development (SQLite)

```bash
npm install
npm run seed          # seeds default, appa.chat (hosted), appb.chat (byoa) + demo users
npm start             # http://localhost:3000 (API at /v1, demo UI at /)
```

Set `SERVE_REFERENCE_APP=false` to run purely headless.

## 2. Production Stack (PostgreSQL 16 + Redis 7 + Caddy TLS)

```bash
cp .env.example .env
# Set PUBLIC_ORIGIN, JWT_SECRET, MESSAGE_KEY, POSTGRES_PASSWORD, MASTER_ADMIN_USERNAMES, SUPER_ADMIN_USERNAMES
docker compose -f docker-compose.prod.yml up -d --build
```

Migrations run automatically on startup via `server/src/db/migrate.js` (`schema_migrations` table on PostgreSQL, `PRAGMA user_version` on SQLite).

## 3. Object Storage & WORM Archival (S3 / R2 / MinIO)

```env
STORAGE_BACKEND=s3
S3_ENDPOINT=https://s3.amazonaws.com
S3_REGION=ap-south-1
S3_BUCKET=speedy-media-prod
S3_WORM_BUCKET=speedy-worm-legal-prod
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

Enable **S3 Object Lock (Compliance Mode)** on `S3_WORM_BUCKET` so not even root DBAs or Super-Admins can alter archived Chain of Custody exports.

## 4. Dual-Control Custody Keys (Ed25519)

Generate a permanent Ed25519 keypair for production evidence signing (store private key in KMS/Vault):

```bash
node -e "const c=require('crypto');const p=c.generateKeyPairSync('ed25519',{publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});console.log(p.privateKey);console.log(p.publicKey);"
```

Set `CUSTODY_SIGNING_PRIVATE_KEY`, `CUSTODY_SIGNING_PUBLIC_KEY`, `CUSTODY_KEY_ID`, and `CUSTODY_REQUIRE_MFA=true`.

## 5. Backups & Health

- Health check: `GET /healthz` returns `{ status, version, uptime, env, db, storage, redis }` (`503` on DB failure).
- SQLite online backups (DB + encrypted uploads + WORM dir): `npm run backup -- --keep 14`
- PostgreSQL backups: `pg_dump "$DATABASE_URL" > speedy-$(date +%F).sql`
- Ensure NTP clock synchronization (`chrony` / `systemd-timesyncd`) on all production hosts for court-defensible UTC timestamps.
