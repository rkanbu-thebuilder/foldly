# Foldly one-command start (Windows PowerShell).
# First run: creates the Python environment, installs everything and builds the UI. Later runs start instantly.
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

Push-Location "$root\backend"
if (-not (Test-Path ".venv")) {
    Write-Host "Creating Python environment..." -ForegroundColor Cyan
    python -m venv .venv
    .\.venv\Scripts\python -m pip install --upgrade pip
    .\.venv\Scripts\python -m pip install -r requirements.txt
}
Pop-Location

if (-not (Test-Path "$root\frontend\dist\index.html")) {
    Write-Host "Building the web interface..." -ForegroundColor Cyan
    Push-Location "$root\frontend"
    npm install
    npm run build
    Pop-Location
}

# OCR languages: keep them in a user folder (no admin rights needed). Tamil is added by default.
$tess = "C:\Program Files\Tesseract-OCR\tessdata"
$userTess = "$env:LOCALAPPDATA\foldly\tessdata"
if ((Test-Path $tess) -and -not (Test-Path "$userTess\tam.traineddata")) {
    Write-Host "Adding Tamil OCR language pack..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force $userTess | Out-Null
    Copy-Item "$tess\eng.traineddata", "$tess\osd.traineddata" $userTess -ErrorAction SilentlyContinue
    Invoke-WebRequest "https://github.com/tesseract-ocr/tessdata_best/raw/main/tam.traineddata" -OutFile "$userTess\tam.traineddata"
}

Write-Host "Foldly is running at http://localhost:8000" -ForegroundColor Green
Start-Process "http://localhost:8000"
& "$root\backend\.venv\Scripts\python" -m uvicorn app.main:app --app-dir "$root\backend" --host 127.0.0.1 --port 8000
