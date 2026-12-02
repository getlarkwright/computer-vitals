# TEMPORARY experiment, removed before merging: does reading disk encryption through the shell
# fail for lack of admin rights, or because of the background sign-in the CI test uses?
$ErrorActionPreference = 'Continue'
$probe = Join-Path $env:RUNNER_TEMP 'probe.ps1'
Set-Content -Path $probe -Encoding ASCII -Value @(
  '$sh = New-Object -ComObject Shell.Application',
  '$a = $null; $b = $null',
  'try { $a = $sh.NameSpace(17).ParseName($env:SystemDrive).ExtendedProperty(''System.Volume.BitLockerProtection'') } catch { $a = ''error: '' + $_.Exception.Message }',
  'try { $b = $sh.NameSpace($env:SystemDrive + ''\'').Self.ExtendedProperty(''System.Volume.BitLockerProtection'') } catch { $b = ''error: '' + $_.Exception.Message }',
  '$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(''Administrators'')',
  '''admin='' + $admin + '' ParseName=['' + $a + ''] Self=['' + $b + '']'''
)
& icacls.exe $env:RUNNER_TEMP /grant 'Users:(OI)(CI)M' /Q | Out-Null
'CI admin, directly: ' + (& powershell -NoProfile -ExecutionPolicy Bypass -File $probe)
Start-Service -Name seclogon
foreach ($kind in @('Users', 'Administrators')) {
  $name = 'cix' + $kind.Substring(0, 3).ToLower()
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $plain = [Convert]::ToBase64String($bytes) + 'Aa1!'
  Write-Output ('::add-mask::' + $plain)
  $secure = ConvertTo-SecureString $plain -AsPlainText -Force
  New-LocalUser -Name $name -Password $secure -PasswordNeverExpires | Out-Null
  Add-LocalGroupMember -Group $kind -Member $name
  $cred = New-Object System.Management.Automation.PSCredential ($name, $secure)
  $o = Join-Path $env:RUNNER_TEMP ($name + '.txt')
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $probe) -Credential $cred -LoadUserProfile -WorkingDirectory $env:RUNNER_TEMP -RedirectStandardOutput $o -Wait
  'Background sign-in, ' + $kind + ': ' + (Get-Content -Raw $o)
}
