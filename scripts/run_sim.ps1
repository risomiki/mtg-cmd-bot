param(
    [string[]]$Decks = @("starter_white.dck", "starter_blue.dck", "starter_red.dck", "starter_green.dck"),
    [string[]]$Bots = @("cautious", "hunter", "avenger", "calm"),
    [string[]]$Names = @(),
    [string[]]$Profiles = @(),
    [int]$Games = 1,
    [string]$Format = "commander",
    [int]$Timeout = 180,
    [Nullable[long]]$Seed = $null,
    [switch]$Quiet,
    [switch]$NoJsonLog,
    [string]$LogFile = "",
    [string]$JsonLogFile = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$forgeGuiDir = Join-Path $repoRoot "forge\forge-gui"
$deckDir = Join-Path $repoRoot "decks"
$profileDir = Join-Path $repoRoot "profiles"
$logDir = Join-Path $repoRoot "logs"

# Locate Java
$javaExe = (Get-Command java -ErrorAction SilentlyContinue).Source
if (-not $javaExe) {
    $fallbackJdk = Get-ChildItem "C:\Users\$env:USERNAME\tools" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($fallbackJdk) {
        $javaExe = Join-Path $fallbackJdk.FullName "bin\java.exe"
    }
}
if (-not $javaExe -or -not (Test-Path $javaExe)) {
    throw "Java 17 executable not found. Please install JDK 17 or set JAVA_HOME."
}

# Locate built Forge jar-with-dependencies
$jarFile = Get-ChildItem (Join-Path $repoRoot "forge\forge-gui-desktop\target") -Filter "forge-gui-desktop-*-jar-with-dependencies.jar" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $jarFile) {
    throw "Forge JAR not found. Run scripts\build_forge.ps1 first."
}

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
if (-not $LogFile) {
    $LogFile = Join-Path $logDir "sim_${Format}_${timestamp}.log"
}
if (-not $NoJsonLog -and -not $JsonLogFile) {
    $JsonLogFile = [System.IO.Path]::ChangeExtension($LogFile, ".json")
}
$errFile = "${LogFile}.stderr.log"

$jvmArgs = @(
    "-Xmx4096m"
    "-Dio.netty.tryReflectionSetAccessible=true"
    "-Dfile.encoding=UTF-8"
    "--add-opens", "java.base/java.util=ALL-UNNAMED"
    "--add-opens", "java.base/java.lang=ALL-UNNAMED"
    "--add-opens", "java.base/java.lang.reflect=ALL-UNNAMED"
    "--add-opens", "java.base/java.text=ALL-UNNAMED"
    "--add-opens", "java.base/java.nio=ALL-UNNAMED"
    "--add-opens", "java.base/java.math=ALL-UNNAMED"
    "--add-opens", "java.base/java.util.concurrent=ALL-UNNAMED"
    "--add-opens", "java.base/java.net=ALL-UNNAMED"
    "--add-opens", "java.desktop/java.beans=ALL-UNNAMED"
    "--add-opens", "java.desktop/javax.swing=ALL-UNNAMED"
    "--add-opens", "java.desktop/java.awt=ALL-UNNAMED"
    "-jar", $jarFile.FullName
    "sim"
    "-d"
) + $Decks + @(
    "-D", $deckDir
    "-f", $Format
    "-n", "$Games"
    "-c", "$Timeout"
)

if ($Bots.Count -gt 0) {
    $jvmArgs += @("-P", $profileDir, "-b") + $Bots
}
if ($Names.Count -gt 0) {
    $jvmArgs += "-N"
    $jvmArgs += $Names
}
if ($Profiles.Count -gt 0) {
    $jvmArgs += "-a"
    $jvmArgs += $Profiles
}
if (-not $NoJsonLog -and $JsonLogFile) {
    $jvmArgs += @("-J", $JsonLogFile)
}
if ($null -ne $Seed) {
    $jvmArgs += @("-s", "$Seed")
}
if ($Quiet) {
    $jvmArgs += "-q"
}

Write-Host "Running Forge simulation ($Format, $Games game(s))..." -ForegroundColor Cyan
Write-Host "Decks: $($Decks -join ', ')" -ForegroundColor DarkGray
if ($Bots.Count -gt 0) {
    Write-Host "Bots:  $($Bots -join ', ')" -ForegroundColor DarkGray
}
Write-Host "Log:   $LogFile" -ForegroundColor DarkGray
if (-not $NoJsonLog -and $JsonLogFile) {
    Write-Host "JSON:  $JsonLogFile" -ForegroundColor DarkGray
}

$escapedArgs = $jvmArgs | ForEach-Object {
    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
}

$proc = Start-Process -FilePath $javaExe `
    -ArgumentList $escapedArgs `
    -WorkingDirectory $forgeGuiDir `
    -NoNewWindow `
    -Wait `
    -PassThru `
    -RedirectStandardOutput $LogFile `
    -RedirectStandardError $errFile

if ($proc.ExitCode -ne 0) {
    Write-Warning "Forge exited with code $($proc.ExitCode). Check $errFile"
    exit $proc.ExitCode
}

Write-Host ""
Write-Host "=== Simulation Summary ===" -ForegroundColor Green
Select-String -Path $LogFile -Pattern '^(Loaded |Game Outcome:|Match Result:|Game Result:|Stopping slow match|Structured JSON match log)' | ForEach-Object {
    Write-Host $_.Line
}
