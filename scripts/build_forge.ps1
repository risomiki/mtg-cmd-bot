param(
    [switch]$Clean,
    [switch]$RunTests,
    [switch]$SkipCheckstyle
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$forgeDir = Join-Path $repoRoot "forge"

# Locate JDK 17 if JAVA_HOME is not set in current session
if (-not $env:JAVA_HOME -or -not (Test-Path (Join-Path $env:JAVA_HOME "bin\java.exe"))) {
    $fallbackJdk = Get-ChildItem "C:\Users\$env:USERNAME\tools" -Directory -Filter "jdk-17*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($fallbackJdk) {
        $env:JAVA_HOME = $fallbackJdk.FullName
        $env:Path = "$($env:JAVA_HOME)\bin;$env:Path"
    }
}

# Locate Maven if not on PATH in current session
if (-not (Get-Command mvn -ErrorAction SilentlyContinue)) {
    $fallbackMvn = Get-ChildItem "C:\Users\$env:USERNAME\tools" -Directory -Filter "apache-maven-*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($fallbackMvn) {
        $env:Path = "$($fallbackMvn.FullName)\bin;$env:Path"
    }
}

$mvnArgs = @("-B")
if ($Clean) { $mvnArgs += "clean" }
$mvnArgs += @("package", "-pl", "forge-gui-desktop", "-am")
if (-not $RunTests) { $mvnArgs += "-DskipTests" }
if ($SkipCheckstyle) { $mvnArgs += "-Dcheckstyle.skip=true" }

Write-Host "Building Forge (forge-gui-desktop + dependencies)..." -ForegroundColor Cyan
Write-Host "Command: mvn $($mvnArgs -join ' ')" -ForegroundColor DarkGray

Push-Location $forgeDir
try {
    & mvn @mvnArgs
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} finally {
    Pop-Location
}

Write-Host "Build completed successfully." -ForegroundColor Green
