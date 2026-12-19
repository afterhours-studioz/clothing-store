# Afterhours Store — Dev, Stage & Prod Deployment Runbook

This guide walks from cloning the repository all the way to running **Development**, **Staging**, and **Production** reliably.

---

## 1. Start From Source (Clone & Branch Setup)

```bash
git clone https://github.com/afterhours-studioz/clothing-store.git
cd clothing-store
```

Set up the three environment branches (`develop` → `staging` → `main`):

```bash
# Push your scaffolded changes first, then create develop & staging branches:
git checkout -b staging && git push -u origin staging
git checkout -b develop && git push -u origin develop
git checkout main
```

**Promotion flow:**
1. Work on `feature/<name>` branched from `develop` → open PR into `develop` (Dev).
2. Open PR from `develop` → `staging` (triggers Staging image build + auto-deploy).
3. Verify Staging, then open PR from `staging` → `main` (triggers Prod image build + manual approval gate + Production deploy).

---

## 2. Development (Local)

You need **Node.js >= 24** (for built-in `node:sqlite`) OR **Docker Desktop**.

### Option A: Native Node 24+
```bash
cp .env.example .env.local
# Edit .env.local and set ADMIN_PASSWORD (minimum 12 characters)
npm ci
npm run dev
```

### Option B: Docker Dev (recommended if host Node < 24)
```bash
docker compose -f compose.dev.yml up --build
```
App runs at `http://localhost:3000` and `/api/health` returns `{"status":"ok","db":true,...}`.

---

## 3. Server Provisioning (Staging & Production)

Use a Linux VPS with **Ubuntu 24.04 LTS** (recommended minimum for Prod: **2 vCPU / 4 GB RAM / 40+ GB SSD** so `sharp` photo processing in `/admin` has comfortable headroom).

Run once on each server (Staging and Production):

```bash
# 1. Install Docker Engine & Compose plugin
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER

# 2. Firewall: allow SSH, HTTP, HTTPS only
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable

# 3. Clone repo into /opt/afterhours
sudo mkdir -p /opt/afterhours && sudo chown $USER:$USER /opt/afterhours
git clone https://github.com/afterhours-studioz/clothing-store.git /opt/afterhours
cd /opt/afterhours

# Checkout the server's branch: 'staging' on Staging, 'main' on Production
git checkout staging   # or: git checkout main
```

Create `.env` on the server (never commit this file):

```bash
cp .env.example .env
nano .env
```

Set these values in `.env`:

| Variable | Staging Example | Production Example |
|---|---|---|
| `ADMIN_PASSWORD` | `<strong-stage-password-12+>` | `<strong-prod-password-12+>` |
| `APP_ENV` | `staging` | `production` |
| `APP_DOMAIN` | `stage.yourdomain.com` | `yourdomain.com` |
| `IMAGE_NAME` | `ghcr.io/afterhours-studioz/clothing-store` | `ghcr.io/afterhours-studioz/clothing-store` |
| `IMAGE_TAG` | `staging` | `prod` |

Log into GHCR (if repository packages are private) and start the stack:

```bash
docker login ghcr.io -u <github-username>
docker compose pull
docker compose up -d
```

Verify health:
```bash
curl -fsS https://yourdomain.com/api/health
```

---

## 4. Cloudflare Edge (DNS, SSL & Caching)

1. Point `yourdomain.com` (`A` record → Prod VPS IP) and `stage.yourdomain.com` (`A` record → Staging VPS IP) in Cloudflare.
2. Set **SSL/TLS mode** to **Full (strict)** (Caddy automatically issues a valid Let's Encrypt certificate).
3. **Important for `/admin/photos`:** Cloudflare's free plan times out single HTTP requests at 100s, while `cut-out.mjs` allows up to 120s. Keep garment photos under ~5–10 MB so cutouts finish in a few seconds, or use an unproxied (DNS-only) admin subdomain if uploading huge raw images.

---

## 5. GitHub Actions CI/CD Setup

In your GitHub repository → **Settings → Environments**, create `staging` and `production`:
- On `production`, enable **Required reviewers** (yourself) so Prod waits for a 1-click approval before deploying.
- Add Secrets to each environment (`STAGING_*` on `staging`, `PROD_*` on `production`):
  - `STAGING_HOST` / `PROD_HOST` (server IP)
  - `STAGING_USER` / `PROD_USER` (SSH user, e.g. `ubuntu`)
  - `STAGING_SSH_KEY` / `PROD_SSH_KEY` (private SSH key for deploy user)
- Add Variables in **Settings → Secrets and variables → Actions → Variables**:
  - `DEPLOY_STAGING` = `true` (once Staging server is ready)
  - `DEPLOY_PROD` = `true` (once Production server is ready)

---

## 6. Backups & Rollback (Production Sustainability)

All persistent state (`shop.db` + uploaded photos) lives in the `app_data` Docker volume mounted at `/data`.

- **SQLite continuous backup (Litestream):**
  ```bash
  cp deploy/litestream.yml.example deploy/litestream.yml
  # Add LITESTREAM_* S3/R2 credentials to .env, then:
  docker compose --profile backup up -d
  ```
- **Uploaded photos backup:** Run a daily cron on the host to sync `/var/lib/docker/volumes/*app_data/_data/photos` to S3 / Cloudflare R2 via `rclone`.
- **Instant rollback:** Every push to `main` publishes an immutable `sha-<commit>` image tag in GHCR. To roll back, set `IMAGE_TAG=sha-<previous>` in `.env` and run `docker compose pull app && docker compose up -d app`.
