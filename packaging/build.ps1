param(
  [string]$Python = 'python',
  [string]$Version = '1.0.0-rc.1',
  [string]$OutputsRoot = '',
  [string]$BuildRoot = ''
)
$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
if (!$OutputsRoot) { $OutputsRoot = Join-Path $ProjectRoot 'dist' }
if (!$BuildRoot) { $BuildRoot = Join-Path $ProjectRoot 'build/photo-manager' }
$OutputsRoot = [System.IO.Path]::GetFullPath($OutputsRoot)
$BuildRoot = [System.IO.Path]::GetFullPath($BuildRoot)
$BundleName = '洗衣机管理器-Windows-' + $Version
$PreviousBundleName = $env:PIANJI_BUNDLE_NAME
$env:PIANJI_BUNDLE_NAME = $BundleName
Push-Location $ProjectRoot
try {
  & $Python packaging/collect_licenses.py licenses
  if ($LASTEXITCODE -ne 0) { throw 'License collection failed' }
  & $Python -m pip freeze | Out-File -Encoding utf8 requirements-lock.txt
  & $Python -m PyInstaller --noconfirm --distpath $OutputsRoot --workpath $BuildRoot packaging/pianji.spec
  if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed' }
  $BundleRoot = Join-Path $OutputsRoot $BundleName
  Copy-Item -LiteralPath README.md -Destination (Join-Path $BundleRoot '使用说明.md') -Force
  $DocsDest = Join-Path $BundleRoot 'docs'
  if (Test-Path $DocsDest) { Remove-Item -Recurse -Force $DocsDest }
  New-Item -ItemType Directory -Force -Path $DocsDest | Out-Null
  Get-ChildItem -Path docs -File | Where-Object {
    $_.Name -like '*更新日志.md' -or $_.Name -eq '使用说明.md' -or $_.Name -like '发布说明-*.md'
  } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $DocsDest $_.Name) -Force
  }
} finally { $env:PIANJI_BUNDLE_NAME = $PreviousBundleName; Pop-Location }
