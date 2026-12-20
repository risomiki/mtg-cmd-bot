param(
    [string[]]$Decks = @("starter_white.dck", "starter_blue.dck", "starter_red.dck", "starter_green.dck"),
    [string[]]$Bots = @("cautious", "hunter", "avenger", "calm"),
    [string[]]$Names = @(),
    [int]$Games = 10,
    [int]$Bracket = 2,
    [int]$Timeout = 180,
    [Nullable[long]]$Seed = $null,
    [switch]$RotateSeats,
    [switch]$IncludeFullTextLog,
    [string]$BatchName = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repoRoot "logs"
$reportDir = Join-Path $repoRoot "reports"
$runSim = Join-Path $PSScriptRoot "run_sim.ps1"
$analyzer = Join-Path $PSScriptRoot "analyze_batch.mjs"

if (-not $BatchName) {
    $BatchName = "batch_" + (Get-Date -Format "yyyyMMdd_HHmmss")
}

$jsonInputs = @()
$quietFlag = -not $IncludeFullTextLog

if ($RotateSeats -and $Games -ge 4 -and $Decks.Count -eq 4) {
    # Split games across 4 rotated seating orders to cancel first-player / seat bias
    $baseCount = [Math]::Floor($Games / 4)
    $rem = $Games % 4
    Write-Host "Running $Games games across 4 rotated seat orders (Batch: $BatchName)..." -ForegroundColor Cyan

    for ($rot = 0; $rot -lt 4; $rot++) {
        $chunkGames = $baseCount + $(if ($rot -lt $rem) { 1 } else { 0 })
        if ($chunkGames -le 0) { continue }

        $rotDecks = @()
        $rotBots = @()
        $rotNames = @()
        for ($i = 0; $i -lt 4; $i++) {
            $idx = ($i + $rot) % 4
            $rotDecks += $Decks[$idx]
            if ($Bots.Count -eq 4) {
                $rotBots += $Bots[$idx]
            }
            if ($Names.Count -eq 4) {
                $rotNames += $Names[$idx]
            }
        }

        $chunkLog = Join-Path $logDir "${BatchName}_rot${rot}.log"
        $chunkJson = Join-Path $logDir "${BatchName}_rot${rot}.json"
        $chunkSeed = if ($null -ne $Seed) { $Seed + ($rot * 1000) } else { $null }

        $simParams = @{
            Decks       = $rotDecks
            Bots        = $rotBots
            Games       = $chunkGames
            Timeout     = $Timeout
            LogFile     = $chunkLog
            JsonLogFile = $chunkJson
        }
        if ($rotNames.Count -eq 4) { $simParams.Names = $rotNames }
        if ($quietFlag) { $simParams.Quiet = $true }
        if ($null -ne $chunkSeed) { $simParams.Seed = $chunkSeed }

        Write-Host "--- Rotation $($rot + 1)/4 ($chunkGames games) ---" -ForegroundColor Yellow
        & $runSim @simParams
        if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
            throw "Simulation chunk rotation $rot failed with exit code $LASTEXITCODE"
        }
        $jsonInputs += $chunkJson
    }
} else {
    $outLog = Join-Path $logDir "${BatchName}.log"
    $outJson = Join-Path $logDir "${BatchName}.json"

    $simParams = @{
        Decks       = $Decks
        Bots        = $Bots
        Games       = $Games
        Timeout     = $Timeout
        LogFile     = $outLog
        JsonLogFile = $outJson
    }
    if ($Names.Count -gt 0) { $simParams.Names = $Names }
    if ($quietFlag) { $simParams.Quiet = $true }
    if ($null -ne $Seed) { $simParams.Seed = $Seed }

    Write-Host "Running $Games games in single JVM batch (Batch: $BatchName)..." -ForegroundColor Cyan
    & $runSim @simParams
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "Simulation batch failed with exit code $LASTEXITCODE"
    }
    $jsonInputs += $outJson
}

$outReportDir = Join-Path $reportDir $BatchName
Write-Host ""
Write-Host "Analyzing batch logs -> $outReportDir" -ForegroundColor Cyan
& node $analyzer --bracket "$Bracket" --out "$outReportDir" @jsonInputs
if ($LASTEXITCODE -ne 0) {
    throw "Batch analysis failed with exit code $LASTEXITCODE"
}

Write-Host ""
Write-Host "Batch pipeline finished! Reports saved to: $outReportDir" -ForegroundColor Green
