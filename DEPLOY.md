# Deploying Foldly to the internet (₹0 hosting)

Foldly is a **hybrid** app:

| Part | Where it runs | Cost |
|---|---|---|
| 29 tools: merge, split, compress, sign, redact, protect, OCR (English + Tamil), compare, … | **in the visitor's browser** (MuPDF + Tesseract compiled to WebAssembly). Files never leave their device. | ₹0: static website on **Cloudflare Pages** |
| 6 Office conversions: PDF ⇄ Word / Excel / PowerPoint | optional **Foldly API server** (LibreOffice, pdf2docx) | ₹0 on **Oracle Cloud Always Free**, or leave it off and they show "Coming soon" |

Because the heavy work happens on each visitor's own computer, the website is just files: no server bills, and it handles any amount of traffic.

**The only thing you may pay for is a domain name** (about ₹500–900 a year for a `.com` or `.in`). You can start on the free `your-project.pages.dev` address and add a domain later, but **Google AdSense needs your own domain**.

---

## Part A: the website on Cloudflare Pages (required, ₹0)

### A1. Publish the source code (licence requirement)

MuPDF and PyMuPDF are licensed under the **GNU AGPL v3**, so a public website must offer its source code.

1. Create a free GitHub account and a **public** repository (for example `foldly`).
2. Push this folder to it. `.env` is git-ignored, so never commit it.
3. You'll put the repository URL in `SITE_SOURCE_URL` (next step). A "Source code" link then appears in the footer.

### A2. Fill in your settings

```powershell
Copy-Item .env.example .env
notepad .env
```

Set at least:

- `SITE_URL`: `https://your-project.pages.dev` for now, or `https://yourdomain.com` once you have a domain;
- `SITE_NAME`;
- `SITE_CONTACT_EMAIL`;
- `SITE_OPERATOR`;
- `SITE_SOURCE_URL`.

Leave `FOLDLY_API_URL` empty unless you do Part B.

### A3. Build the static site

```powershell
.\build-static.ps1
```

This does four things:

1. Downloads the engine files (Tesseract English/Tamil data, Tamil font).
2. Builds the app.
3. Pre-renders every page (all tool pages, guides, legal pages) with titles, descriptions and structured data for Google.
4. Writes `sitemap.xml`, `robots.txt`, `ads.txt` and `_headers`.

The result is the folder **`frontend\dist`**, about 30 MB.

### A4. Upload to Cloudflare Pages

1. Create a free account at <https://dash.cloudflare.com>.
2. Go to **Workers & Pages > Create > Pages > Upload assets** (direct upload).
3. Give the project a name (this becomes `name.pages.dev`), then drag in the **contents** of `frontend\dist`, not the folder itself.
4. Open `https://name.pages.dev` and try a tool. The first use downloads the PDF engine (about 5 MB), after which the browser caches it.

**Updating later:** run `.\build-static.ps1` again, then **Create new deployment** in the same project and upload `frontend\dist` again.

Command-line alternative (same result):

```powershell
npx wrangler pages deploy frontend\dist --project-name foldly
```

### A5. Your own domain (needed for AdSense)

1. Buy a domain. Cloudflare Registrar sells at cost, or use Namecheap or Porkbun.
2. In the Pages project, go to **Custom domains > Set up a custom domain** and enter `yourdomain.com`. If the domain is on Cloudflare, DNS is configured automatically.
3. Change `SITE_URL` in `.env` to `https://yourdomain.com`, then run `.\build-static.ps1` and upload again. Canonical links and the sitemap must use the real domain.

---

## Part B: optional conversion server for Office files (₹0 on Oracle Always Free)

Skip this at first. Without it, the six Office conversions show "Coming soon" and everything else works.

**Oracle Cloud Always Free** gives a permanently free Arm VM (up to 4 CPUs and 24 GB RAM), which is plenty for LibreOffice.

1. Sign up at <https://www.oracle.com/cloud/free/>. A card is required for identity verification; Always Free resources are not charged.
2. Go to **Compute > Instances > Create**:
   - Image: **Ubuntu 24.04**;
   - Shape: **VM.Standard.A1.Flex** (Ampere), 2–4 OCPU and 12–24 GB;
   - add your SSH key.
3. Open ports 80 and 443:
   - in **Networking > VCN > Security List**, add Ingress rules for TCP 80 and TCP 443 from `0.0.0.0/0`;
   - on the VM itself, Oracle's Ubuntu image blocks them, so run:

   ```bash
   sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
4. In your DNS (Cloudflare), add an `A` record **`api`** pointing to the VM's public IP, as **DNS only** (grey cloud).
5. On the VM:

   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   git clone https://github.com/your-username/foldly.git && cd foldly
   cp .env.example .env && nano .env
   ```

   In the server's `.env`:

   ```
   SITE_DOMAIN=api.yourdomain.com
   SITE_URL=https://yourdomain.com
   FOLDLY_CORS=https://yourdomain.com,https://your-project.pages.dev
   ```

   Then start it (the first build takes 10–15 minutes):

   ```bash
   sudo docker compose up -d --build
   ```

   Caddy gets the HTTPS certificate automatically. Check `https://api.yourdomain.com/api/health`: `"libreoffice": true` means it's ready.
6. On your PC, set `FOLDLY_API_URL=https://api.yourdomain.com` in `.env`. Then run `.\build-static.ps1` and upload `frontend\dist` again. The Office tools switch from "Coming soon" to working, and they go back to "Coming soon" automatically if the server is ever down.

**Updating the server:**

```bash
git pull && sudo docker compose up -d --build
```

Files sent to the server are deleted automatically within 60 minutes, and visitors see "Sent securely to our server and deleted within 1 hour" on those tools.

---

## Part C: Google Search and AdSense

### Search engines

1. **Google Search Console:** add the domain property (verify with a DNS TXT record), then submit `https://yourdomain.com/sitemap.xml`.
2. **Bing Webmaster Tools:** import from Search Console.
3. What's already built in:
   - every tool has its own URL (for example `/compress-pdf`), with title, description, how-to steps and FAQ pre-rendered in the HTML;
   - structured data (SoftwareApplication, HowTo, FAQPage);
   - three guides.

### AdSense

Apply once the site has been live on **your own domain** for a few weeks with some visitors. Brand-new sites are often rejected.

1. Before applying, check:
   - About, Privacy, Terms and Contact show your real details (`SITE_OPERATOR`, `SITE_CONTACT_EMAIL`);
   - every page works on mobile.

   Have someone knowledgeable glance at the Privacy and Terms templates in `backend/app/pages.py`.
2. Sign up at <https://adsense.google.com> with your Google account and add your site.
3. Put your publisher id (`ca-pub-…`) in `.env` as `ADSENSE_CLIENT`, then rebuild and upload. The build adds the AdSense code and verification meta tag to every page and writes `ads.txt`.
4. In AdSense, go to **Privacy & messaging** and create the free **European regulations (GDPR) consent message**.
5. After approval, turn on **Auto ads**, or create three display units and put their ids in `ADSENSE_SLOT_TOOL`, `ADSENSE_SLOT_RESULT` and `ADSENSE_SLOT_CONTENT`. Those slots sit away from buttons on purpose: accidental clicks get accounts banned.
6. Payment details (PAN, bank account, tax info) are entered by you inside AdSense, never in this app.

---

## Alternative: everything on one paid server

If you prefer one server for everything (no Cloudflare Pages), the Docker setup serves the website and the API together:

1. Set `SITE_DOMAIN=yourdomain.com` and `SITE_URL=https://yourdomain.com`.
2. Run `docker compose up -d --build` on a 4 vCPU / 8 GB VPS (Hetzner, Hostinger, Contabo).
3. Point the domain's `A` record at it.

Browser tools still run on visitors' devices.

## Limits and running notes

- **Browser tools:** no upload limits. Speed depends on the visitor's device (OCR of a 20-page scan takes about a minute on a typical laptop).
- **Server tools:** limits are set in `.env`. Defaults: 100 MB, 1,500 pages, a 10-minute timeout and per-visitor rate limits.
- **Uptime:** a free UptimeRobot monitor on `https://api.yourdomain.com/api/health` (if you run Part B).
- **Backups:** there's no database. Keep your `.env` safe; everything else is in git.
