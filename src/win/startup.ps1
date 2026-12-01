# Computer Vitals, facts for check_startup on Windows.
# Read-only: lists what Windows starts at sign-in and whether each one is turned on. It prints
# program names only, never the full command lines. One line of JSON. No double quotes in this file.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$r = @{}
function Step([string]$name, [scriptblock]$block) { try { $script:r[$name] = & $block } catch { $script:r[$name] = $null } }

$me = ''
try { $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } catch { }

Step 'commands' {
  @(Get-CimInstance Win32_StartupCommand | ForEach-Object {
    $loc = [string]$_.Location
    $kind = 'user'
    if ($loc -match '^HKLM' -or $loc -match 'Common Startup') { $kind = 'all' }
    elseif ($loc -match 'S-1-5-(18|19|20)(\\|$)') { $kind = 'system' }
    elseif ($loc -match 'S-1-5-21-' -and $me -and $loc -notmatch [regex]::Escape($me)) { $kind = 'other' }
    $exe = $null
    $m = [regex]::Match([string]$_.Command, '([^\\/]+?)\.exe', 'IgnoreCase')
    if ($m.Success) { $exe = $m.Groups[1].Value }
    @{ name = [string]$_.Name; kind = $kind; exe = $exe }
  })
}
# The on/off switches behind Settings > Apps > Startup. First byte: even = on, odd = off.
Step 'approved' {
  $out = @{}
  $skip = 'PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider'
  foreach ($root in 'HKCU:', 'HKLM:') {
    foreach ($leaf in 'Run', 'Run32', 'StartupFolder') {
      $p = Get-ItemProperty -Path ($root + '\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\' + $leaf) -ErrorAction SilentlyContinue
      if ($p) {
        foreach ($v in $p.PSObject.Properties) {
          if ($skip -notcontains $v.Name -and $v.Value -is [byte[]] -and $v.Value.Length -gt 0) { $out[[string]$v.Name] = [int]$v.Value[0] }
        }
      }
    }
  }
  $out
}
# Store apps register their own startup tasks. State: 2 or 4 = on, anything else = off.
Step 'tasks' {
  $base = 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData'
  @(Get-ChildItem -Path $base -ErrorAction SilentlyContinue | ForEach-Object {
    $pkg = [string]$_.PSChildName
    Get-ChildItem -Path $_.PSPath -ErrorAction SilentlyContinue | ForEach-Object {
      $s = (Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue).State
      if ($null -ne $s) { @{ pkg = $pkg; state = [int]$s } }
    }
  })
}

$json = ConvertTo-Json -InputObject $r -Depth 6 -Compress
[regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
