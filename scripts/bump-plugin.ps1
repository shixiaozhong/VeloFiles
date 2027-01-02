#Requires -Version 7.0
[CmdletBinding(SupportsShouldProcess)]
param(
  [Parameter(Mandatory, Position=0)][string]$Name,
  [Parameter(Mandatory, Position=1)][string]$Version,
  [switch]$Beta,
  [switch]$Stable
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/plugin-version.ps1"
if ($Beta -and $Stable) { throw "Choose either -Beta or -Stable." }
$source = Get-PluginSource $Name
$old = [version]$source.Version
$next = switch -Regex ($Version) {
  '^patch$' { "$($old.Major).$($old.Minor).$($old.Build + 1)" }
  '^minor$' { "$($old.Major).$($old.Minor + 1).0" }
  '^major$' { "$($old.Major + 1).0.0" }
  '\A(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\z' { $Version }
  default { throw "Specify patch, minor, major or a major.minor.patch version." }
}
if ([version]$next -le $old) { throw "New version $next must be greater than $old." }
$updated = [ordered]@{}
foreach ($leaf in $source.Files.Keys) {
  $updated[$leaf] = [regex]::Replace($source.Files[$leaf], $source.Patterns[$leaf], {
    param($match)
    $match.Groups['before'].Value + $next
  })
}
$json = $updated['plugin.json']
if ($source.Manifest.ui) {
  $build = [long]$source.Manifest.ui.build + 1
  if ($build -gt [uint32]::MaxValue) { throw "UI build overflow." }
  $json = [regex]::Replace($json, '("build"\s*:\s*)\d+', { param($match) $match.Groups[1].Value + $build })
  if (($json | ConvertFrom-Json).ui.build -ne $build) { throw "Missing UI build." }
  $updated['plugin.json'] = $json
}
if ($Beta -or $Stable) {
  $betaPattern = '(?m)^[ \t]*"beta"\s*:\s*(true|false),[ \t]*\r?\n'
  $json = $json -creplace $betaPattern, ''
  if ($Beta) {
    $json = [regex]::Replace($json, '(?m)^(?<indent>[ \t]*)"version":[^\r\n]+,(?<nl>\r?\n)', {
      param($match)
      $match.Value + $match.Groups['indent'].Value + '"beta": true,' + $match.Groups['nl'].Value
    })
  }
}
$verified = $json | ConvertFrom-Json
if ($verified.version -cne $next -or ($Stable -and $verified.beta) -or ($Beta -and !$verified.beta)) {
  throw "Check plugin.json formatting. Version or beta edit could not be applied."
}
$updated['plugin.json'] = $json
$status = if ($verified.beta) { "Beta" } else { "stable" }
if (!$PSCmdlet.ShouldProcess($Name, "Bump $old to $next ($status)")) { return }
$written = @()
try {
  foreach ($leaf in $updated.Keys) {
    $path = Join-Path $source.Directory $leaf
    [IO.File]::WriteAllText($path, $updated[$leaf])
    $written += $leaf
  }
  $result = Get-PluginSource $Name
  Write-Host "$Name $old -> $($result.Version) ($status). Ready for batch selection."
} catch {
  foreach ($leaf in $written) {
    [IO.File]::WriteAllText((Join-Path $source.Directory $leaf), $source.Files[$leaf])
  }
  throw
}
