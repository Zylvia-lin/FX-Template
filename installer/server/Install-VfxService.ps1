#Requires -RunAsAdministrator
param(
    [string]$Config = (Join-Path $PSScriptRoot 'server.json'),
    [PSCredential]$Credential
)

$ErrorActionPreference = 'Stop'
$configPath = (Resolve-Path -LiteralPath $Config).Path
$executable = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'VfxTemplateService.exe')).Path
$configuration = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json
$identity = if ($Credential) {
    ([Security.Principal.NTAccount]::new($Credential.UserName)).Translate([Security.Principal.SecurityIdentifier])
} else { [Security.Principal.SecurityIdentifier]::new('S-1-5-19') }
function Grant-ServiceAccess([string]$Path, [bool]$Directory, [Security.AccessControl.FileSystemRights]$Rights) {
    $acl = Get-Acl -LiteralPath $Path
    if ($Directory) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity, $Rights,
            [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',
            [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
    } else {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity, $Rights,
            [Security.AccessControl.AccessControlType]::Allow)
    }
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $Path -AclObject $acl
}
$directories = @((Join-Path $PSScriptRoot 'logs'), $configuration.libraryRoot)
if ($configuration.backup.directory) { $directories += $configuration.backup.directory }
foreach ($directory in $directories) {
    if (!$directory -or ![IO.Path]::IsPathRooted($directory) -or
        [IO.Path]::GetPathRoot($directory) -eq [IO.Path]::GetFullPath($directory)) {
        throw 'Use dedicated absolute library and backup directories in server.json.'
    }
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    Grant-ServiceAccess $directory $true ([Security.AccessControl.FileSystemRights]::Modify)
}
Grant-ServiceAccess $configPath $false ([Security.AccessControl.FileSystemRights]::Read)
$configDirectory = Split-Path -Parent $configPath
$catalogFile = Join-Path $configDirectory 'fx-agent-catalog.json'
if (!(Test-Path -LiteralPath $catalogFile)) { [IO.File]::WriteAllText($catalogFile, '{}') }
Grant-ServiceAccess $catalogFile $false ([Security.AccessControl.FileSystemRights]::Modify)
if ($configuration.database.passwordFile) {
    $passwordFile = if ([IO.Path]::IsPathRooted($configuration.database.passwordFile)) {
        $configuration.database.passwordFile
    } else { Join-Path $configDirectory $configuration.database.passwordFile }
    Grant-ServiceAccess $passwordFile $false ([Security.AccessControl.FileSystemRights]::Read)
}
$parameters = @{
    Name = 'VfxTemplateLibrary'
    DisplayName = 'VFX Template Library'
    BinaryPathName = ('"{0}" "{1}"' -f $executable, $configPath)
    StartupType = 'Automatic'
}
if ($Credential) { $parameters.Credential = $Credential }
else { $parameters.Credential = [PSCredential]::new('NT AUTHORITY\LocalService', [Security.SecureString]::new()) }
New-Service @parameters
