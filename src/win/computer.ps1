# Computer Vitals, facts for check_computer on Windows.
# Read-only: it asks Windows for numbers and reads a few settings. It changes nothing and
# takes no input. It prints one line of JSON. This file must not contain double quotes
# (see src/lib/win.js for why).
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

# Two readings of every program's processor time, about 1.5 seconds apart. The gap is filled
# with the other questions below.
$pq = 'SELECT Name,IDProcess,PercentProcessorTime,Timestamp_Sys100NS,WorkingSetPrivate FROM Win32_PerfRawData_PerfProc_Process'
$dq = 'SELECT Name,PercentIdleTime,Timestamp_Sys100NS FROM Win32_PerfRawData_PerfDisk_PhysicalDisk'
$p1 = @(); $d1 = @()
if ($cim) { try { $p1 = @(Get-CimInstance -Query $pq) } catch { } }
if ($cim) { try { $d1 = @(Get-CimInstance -Query $dq) } catch { } }
$clock = [Diagnostics.Stopwatch]::StartNew()

CimStep 'os' {
  $o = Get-CimInstance Win32_OperatingSystem
  @{ caption = [string]$o.Caption; build = [string]$o.BuildNumber; totalKb = [double]$o.TotalVisibleMemorySize; freeKb = [double]$o.FreePhysicalMemory; commitLimitKb = [double]$o.TotalVirtualMemorySize; commitFreeKb = [double]$o.FreeVirtualMemory; boot = $o.LastBootUpTime.ToUniversalTime().ToString('o') }
}
CimStep 'model' { [string](Get-CimInstance Win32_ComputerSystem).Model }
CimStep 'disks' {
  @(Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_PhysicalDisk | ForEach-Object { @{ id = [string]$_.DeviceId; media = [int]$_.MediaType; health = [int]$_.HealthStatus; bus = [int]$_.BusType } })
}
CimStep 'drives' { @(Get-CimInstance Win32_DiskDrive | ForEach-Object { @{ index = [int]$_.Index; status = [string]$_.Status } }) }
CimStep 'sysDisk' {
  $ld = Get-CimInstance Win32_LogicalDisk -Filter ('DeviceID=''' + $env:SystemDrive + '''')
  $p = Get-CimAssociatedInstance -InputObject $ld -ResultClassName Win32_DiskPartition | Select-Object -First 1
  [int]$p.DiskIndex
}
Step 'restartUpdate' { Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired' }
Step 'restartServicing' { Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending' }
Step 'fastStartup' { [int](Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power').HiberbootEnabled }
CimStep 'battery' {
  $b = Get-CimInstance Win32_Battery | Select-Object -First 1
  if ($null -eq $b) { return @{ present = $false } }
  $out = @{ present = $true; percent = [int]$b.EstimatedChargeRemaining; status = [int]$b.BatteryStatus }
  try { $out.full = [double](Get-CimInstance -Namespace root/WMI -ClassName BatteryFullChargedCapacity | Select-Object -First 1).FullChargedCapacity } catch { }
  try { $out.design = [double](Get-CimInstance -Namespace root/WMI -ClassName BatteryStaticData | Select-Object -First 1).DesignedCapacity } catch { }
  try { $out.cycles = [int](Get-CimInstance -Namespace root/WMI -ClassName BatteryCycleCount | Select-Object -First 1).CycleCount } catch { }
  $out
}
Step 'power' {
  $p = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes'
  @{ scheme = [string]$p.ActivePowerScheme; overlayAc = [string]$p.ActiveOverlayAcPowerScheme; overlayDc = [string]$p.ActiveOverlayDcPowerScheme }
}
Step 'energySaver' {
  $null = [Windows.System.Power.PowerManager, Windows.System.Power, ContentType = WindowsRuntime]
  [string][Windows.System.Power.PowerManager]::EnergySaverStatus
}

$wait = 1500 - $clock.ElapsedMilliseconds
if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }

CimStep 'procs' {
  $p2 = @(Get-CimInstance -Query $pq)
  $prev = @{}
  foreach ($p in $p1) { $prev[[string]$p.IDProcess + '|' + $p.Name] = $p }
  @(foreach ($p in $p2) {
    if ($p.Name -eq '_Total' -or $p.Name -eq 'Idle' -or $p.IDProcess -eq $PID) { continue }
    $o = $prev[[string]$p.IDProcess + '|' + $p.Name]
    $c = 0
    if ($o) {
      $dt = [double]$p.Timestamp_Sys100NS - [double]$o.Timestamp_Sys100NS
      if ($dt -gt 0) { $c = [math]::Round(100 * ([double]$p.PercentProcessorTime - [double]$o.PercentProcessorTime) / $dt, 1) }
    }
    @{ n = [string]$p.Name; c = $c; m = [double]$p.WorkingSetPrivate }
  })
}
CimStep 'diskBusy' {
  $d2 = @(Get-CimInstance -Query $dq)
  $want = '* ' + $env:SystemDrive + '*'
  $a = $d1 | Where-Object { $_.Name -like $want } | Select-Object -First 1
  $b = $d2 | Where-Object { $_.Name -like $want } | Select-Object -First 1
  if ($null -eq $a -or $null -eq $b) {
    $a = $d1 | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
    $b = $d2 | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
  }
  $dt = [double]$b.Timestamp_Sys100NS - [double]$a.Timestamp_Sys100NS
  if ($dt -le 0) { return $null }
  $busy = 100 * (1 - (([double]$b.PercentIdleTime - [double]$a.PercentIdleTime) / $dt))
  [math]::Round([math]::Max(0, [math]::Min(100, $busy)), 1)
}

$json = ConvertTo-Json -InputObject $r -Depth 6 -Compress
[regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
