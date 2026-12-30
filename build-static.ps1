# Build the zero-cost static website (for Cloudflare Pages). Output: frontend\dist
# Run from the repo folder:  .\build-static.ps1
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

Push-Location "$root\backend"
if (-not (Test-Path ".venv")) { python -m venv .venv }
.\.venv\Scripts\python -m pip install --quiet --disable-pip-version-check -r requirements.txt
Pop-Location

Push-Location "$root\frontend"
npm install
npm run build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
Pop-Location

& "$root\backend\.venv\Scripts\python" "$root\backend\export_static.py"
if ($LASTEXITCODE -ne 0) { throw "Static export failed" }
Write-Host ""
Write-Host "Done. Upload the folder frontend\dist to Cloudflare Pages (see DEPLOY.md)." -ForegroundColor Green
