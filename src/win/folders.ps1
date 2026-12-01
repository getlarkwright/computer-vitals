# Computer Vitals, where this person's standard folders and drives are on Windows.
# Read-only. The folder locations are used to measure sizes and are never shown.
# One line of JSON. No double quotes in this file.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$r = @{}
function Step([string]$name, [scriptblock]$block) { try { $script:r[$name] = & $block } catch { $script:r[$name] = $null } }

Step 'folders' {
  $f = @{}
  $f.documents = [Environment]::GetFolderPath('MyDocuments')
  $f.desktop = [Environment]::GetFolderPath('Desktop')
  $f.pictures = [Environment]::GetFolderPath('MyPictures')
  $f.videos = [Environment]::GetFolderPath('MyVideos')
  $f.music = [Environment]::GetFolderPath('MyMusic')
  $f.profile = [Environment]::GetFolderPath('UserProfile')
  $f.localAppData = [Environment]::GetFolderPath('LocalApplicationData')
  $f.appData = [Environment]::GetFolderPath('ApplicationData')
  $f.temp = [IO.Path]::GetTempPath()
  try { $f.downloads = [string](New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch { }
  $f
}
Step 'oneDrive' { @(@($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ } | Select-Object -Unique) }
Step 'sid' { [string][Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
Step 'drives' { @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 2 -or $_.DriveType -eq 3 } | ForEach-Object { @{ letter = [string]$_.DeviceID; size = [double]$_.Size; free = [double]$_.FreeSpace; type = [int]$_.DriveType } }) }
Step 'systemDrive' { [string]$env:SystemDrive }

$json = ConvertTo-Json -InputObject $r -Depth 6 -Compress
[regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
