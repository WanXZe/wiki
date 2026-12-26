$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Stop-PortOccupants([int[]]$Ports) {
    foreach ($port in $Ports) {
        $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        foreach ($c in $conns) {
            if ($c.OwningProcess -gt 0) {
                $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
                Write-Host "[cleanup] Port $port occupied by $($proc.ProcessName) (PID $($c.OwningProcess)), stopping tree..." -ForegroundColor Yellow
                & taskkill /PID $c.OwningProcess /T /F 2>$null | Out-Null
            }
        }
    }
}

Write-Host "[1/4] Syncing modules from modules/* (Go) ..." -ForegroundColor Cyan
Push-Location $root
try {
    & go run ./scripts/sync_modules.go
    if ($LASTEXITCODE -ne 0) { throw "sync_modules failed" }
} finally {
    Pop-Location
}

Write-Host "[2/4] Cleaning stale processes on ports 8080 & 3001 ..." -ForegroundColor Cyan
Stop-PortOccupants -Ports @(8080, 3001)
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $root "frontend\.next")

Write-Host "[3/4] Building Go backend binary ..." -ForegroundColor Cyan
$backendExe = Join-Path $root "backend\bin\hub-server.exe"
Push-Location $root
try {
    & go build -o $backendExe ./backend/cmd/server
    if ($LASTEXITCODE -ne 0) { throw "go build failed" }
} finally {
    Pop-Location
}

Write-Host "[4/4] Starting backend (8080) & frontend (3001) ..." -ForegroundColor Cyan
$backend = Start-Process -FilePath $backendExe `
    -WorkingDirectory (Join-Path $root "backend") `
    -NoNewWindow -PassThru

$nextBin = Join-Path $root "frontend\node_modules\next\dist\bin\next"
$frontend = Start-Process -FilePath "node" `
    -ArgumentList "`"$nextBin`" dev -p 3001" `
    -WorkingDirectory (Join-Path $root "frontend") `
    -NoNewWindow -PassThru

Start-Sleep -Seconds 2
if ($backend.HasExited) {
    & taskkill /PID $frontend.Id /T /F 2>$null | Out-Null
    throw "Backend exited immediately with code $($backend.ExitCode)"
}
if ($frontend.HasExited) {
    & taskkill /PID $backend.Id /T /F 2>$null | Out-Null
    throw "Frontend exited immediately with code $($frontend.ExitCode)"
}

Write-Host ""
Write-Host "DevHub is running!" -ForegroundColor Green
Write-Host "  Frontend : http://localhost:3001" -ForegroundColor Green
Write-Host "  Backend  : http://localhost:8080" -ForegroundColor Green
Write-Host "  Console  : http://localhost:3001/login  (admin / admin123)" -ForegroundColor Yellow
Write-Host "Press Ctrl+C to stop both services cleanly."
Write-Host ""

try {
    while (-not $backend.HasExited -and -not $frontend.HasExited) {
        Start-Sleep -Milliseconds 500
    }
    Write-Host "A child process exited (backend=$($backend.HasExited), frontend=$($frontend.HasExited)). Stopping remaining..." -ForegroundColor Red
} finally {
    foreach ($p in @($backend, $frontend)) {
        if ($p -and -not $p.HasExited) {
            & taskkill /PID $p.Id /T /F 2>$null | Out-Null
        }
    }
    Write-Host "DevHub stopped cleanly." -ForegroundColor Cyan
}
