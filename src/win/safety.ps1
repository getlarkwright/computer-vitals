# Computer Vitals, facts for check_safety on Windows.
# Read-only: reads security settings. It changes nothing, scans no files and contacts nothing.
# One line of JSON. No double quotes in this file.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$r = @{}
function Step([string]$name, [scriptblock]$block) { try { $script:r[$name] = & $block } catch { $script:r[$name] = $null } }
# When WMI refuses or is broken, every WMI question takes seconds to fail, and enough of them run
# past the time limit, which loses the readings that do work. So ask once, and if WMI does not
# answer, skip the WMI questions (CimStep) and keep the rest.
$cim = $true
try { $null = Get-CimInstance -ClassName Win32_OperatingSystem -Property Caption } catch { $cim = $false }
$r['wmi'] = $cim
function CimStep([string]$name, [scriptblock]$block) { if ($script:cim) { Step $name $block } else { $script:r[$name] = $null } }

Step 'firewall' {
  $base = 'HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\'
  @{ domain = [int](Get-ItemProperty ($base + 'DomainProfile')).EnableFirewall; private = [int](Get-ItemProperty ($base + 'StandardProfile')).EnableFirewall; public = [int](Get-ItemProperty ($base + 'PublicProfile')).EnableFirewall }
}
CimStep 'firewallProducts' { @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct | ForEach-Object { @{ name = [string]$_.displayName; state = [double]$_.productState } }) }
CimStep 'antivirus' { @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct | ForEach-Object { @{ name = [string]$_.displayName; state = [double]$_.productState } }) }
CimStep 'defender' {
  $d = Get-CimInstance -Namespace root/Microsoft/Windows/Defender -ClassName MSFT_MpComputerStatus
  @{ enabled = [bool]$d.AntivirusEnabled; realtime = [bool]$d.RealTimeProtectionEnabled; signatureAgeDays = [double]$d.AntivirusSignatureAge }
}
Step 'bitlocker' {
  $v = (New-Object -ComObject Shell.Application).NameSpace(17).ParseName($env:SystemDrive).ExtendedProperty('System.Volume.BitLockerProtection')
  if ($null -eq $v) { return $null }
  [int]$v
}
Step 'version' {
  $v = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  @{ display = [string]$v.DisplayVersion; build = [string]$v.CurrentBuild; ubr = [int]$v.UBR; edition = [string]$v.EditionID; type = [string]$v.InstallationType }
}
CimStep 'lastUpdate' {
  $d = Get-CimInstance Win32_QuickFixEngineering | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn | Select-Object -Last 1
  if ($null -eq $d) { return $null }
  $d.InstalledOn.ToString('yyyy-MM-dd')
}
Step 'pausedUntil' { [string](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' -ErrorAction SilentlyContinue).PauseUpdatesExpiryTime }
Step 'noAutoUpdate' { [int](Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' -ErrorAction SilentlyContinue).NoAutoUpdate }
Step 'autoLogon' { [string](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').AutoAdminLogon }
Step 'uac' { [int](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System').EnableLUA }
Step 'remoteDesktop' { [int](Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server').fDenyTSConnections }
Step 'sshServer' {
  $s = Get-Service -Name sshd -ErrorAction SilentlyContinue
  if ($null -eq $s) { return $false }
  [string]$s.Status -eq 'Running'
}
# Folders shared from this computer. Only the count is reported, never their names.
CimStep 'sharedFolders' { @(Get-CimInstance Win32_Share | Where-Object { $_.Type -eq 0 }).Count }
CimStep 'networkCategory' { @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetConnectionProfile | ForEach-Object { [int]$_.NetworkCategory }) }
CimStep 'laptop' { [bool](Get-CimInstance Win32_Battery | Select-Object -First 1) }
Step 'backup' {
  $docs = [Environment]::GetFolderPath('MyDocuments')
  $roots = @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ }
  $inside = $false
  foreach ($x in $roots) { if ($docs.StartsWith($x, [StringComparison]::OrdinalIgnoreCase)) { $inside = $true } }
  $prof = [Environment]::GetFolderPath('UserProfile')
  @{ oneDrive = [bool]$roots; documentsInOneDrive = $inside; dropbox = (Test-Path (Join-Path $prof 'Dropbox')); iCloudDrive = (Test-Path (Join-Path $prof 'iCloudDrive')) }
}

$json = ConvertTo-Json -InputObject $r -Depth 6 -Compress
[regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
