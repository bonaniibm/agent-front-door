<#
.SYNOPSIS
  Deploys the Front Door API to Azure Functions (Flex Consumption). Safe to re-run.

.DESCRIPTION
  1. Creates the resource group and deploys infra/main.bicep (storage, Flex plan, function app, role assignments).
  2. Packages api/ and publishes it with One Deploy.
  3. Saves the URL and the default function key to .deploy/azure.local.json (not committed).

  Reads the Dataverse app registration from .deploy/app-registration.local.json. Only ARM calls scoped to the
  given subscription are used (some az commands enumerate every tenant you're signed in to and fail on an
  expired one).

.EXAMPLE
  ./scripts/deploy-api.ps1 -SubscriptionId <guid> -DataverseUrl https://<org>.crm.dynamics.com
#>
param(
    [Parameter(Mandatory)] [string] $SubscriptionId,
    [Parameter(Mandatory)] [string] $DataverseUrl,
    [string] $ResourceGroup = "rg-agent-front-door",
    [string] $Location = "eastus",
    [string] $CorsOrigin = "http://localhost:5173"
)
# Not "Stop": in Windows PowerShell 5.1 that turns az's warnings on stderr into fatal errors.
$ErrorActionPreference = "Continue"
$env:AZURE_CORE_ENABLE_BROKER_ON_WINDOWS = "false"
$root = Split-Path -Parent $PSScriptRoot
$deployDir = Join-Path $root ".deploy"
New-Item -ItemType Directory -Force $deployDir | Out-Null
$statePath = Join-Path $deployDir "azure.local.json"
$reg = Get-Content (Join-Path $deployDir "app-registration.local.json") -Raw | ConvertFrom-Json

function Invoke-Az { $out = & az @args; if ($LASTEXITCODE -ne 0) { throw "az $($args[0..2] -join ' ') failed (exit $LASTEXITCODE)" }; $out }

$suffix = $null
if (Test-Path $statePath) {
    $prev = Get-Content $statePath -Raw | ConvertFrom-Json
    $suffix = if ($prev.suffix) { $prev.suffix } elseif ($prev.functionApp) { $prev.functionApp -replace '^func-afd-', '' } else { $null }
}
if (-not $suffix) { $suffix = -join ((97..122) + (48..57) | Get-Random -Count 6 | ForEach-Object { [char]$_ }) }
$state = [pscustomobject]@{ suffix = $suffix }

# Signing key for mandates: generated once, kept in .deploy (never committed).
$keyPath = Join-Path $deployDir "signing-key.local.pem"
if (-not (Test-Path $keyPath)) {
    # node writes the file itself: piping through PowerShell would drop the PEM's line breaks.
    node -e "const c=require('crypto');const {privateKey}=c.generateKeyPairSync('ec',{namedCurve:'P-256'});require('fs').writeFileSync(process.argv[1],privateKey.export({type:'pkcs8',format:'pem'}))" $keyPath
}
$pem = (Get-Content $keyPath -Raw).Trim() -replace "`r?`n", "\n"

Write-Host "1/3 Infrastructure ($ResourceGroup, $Location)"
Invoke-Az group create --subscription $SubscriptionId -n $ResourceGroup -l $Location --tags project=agent-front-door -o none
$params = @{
    '$schema' = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'; contentVersion = '1.0.0.0'
    parameters = @{
        suffix = @{ value = $state.suffix }; dataverseUrl = @{ value = $DataverseUrl }; dataverseTenantId = @{ value = $reg.tenantId }
        dataverseClientId = @{ value = $reg.appId }; dataverseClientSecret = @{ value = $reg.secret }; signingKey = @{ value = $pem }
        corsOrigin = @{ value = $CorsOrigin }
    }
}
$paramPath = Join-Path $deployDir "main.parameters.local.json"
$params | ConvertTo-Json -Depth 5 | Out-File -Encoding utf8 $paramPath
try {
    $out = Invoke-Az deployment group create --subscription $SubscriptionId -g $ResourceGroup -n agent-front-door `
        --template-file (Join-Path $root "infra/main.bicep") --parameters "@$paramPath" --query properties.outputs -o json | ConvertFrom-Json
} finally { Remove-Item $paramPath -ErrorAction SilentlyContinue }  # holds secrets
$appName = $out.functionAppName.value
$url = $out.url.value

Write-Host "2/3 Package + One Deploy to $appName"
Push-Location (Join-Path $root "api")
try { node scripts/package.mjs | Out-Null; if ($LASTEXITCODE -ne 0) { throw "package failed" } } finally { Pop-Location }
$token = Invoke-Az account get-access-token --subscription $SubscriptionId --query accessToken -o tsv
$zip = Join-Path $root "api/api.zip"
$scm = "https://$appName.scm.azurewebsites.net/api/publish?RemoteBuild=false&Deployer=agent-front-door"
$resp = Invoke-WebRequest -UseBasicParsing -Method Post -Uri $scm -InFile $zip -ContentType "application/zip" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 600
Write-Host "   publish -> HTTP $($resp.StatusCode)"

Write-Host "3/3 Function key"
$siteId = "/subscriptions/$SubscriptionId/resourceGroups/$ResourceGroup/providers/Microsoft.Web/sites/$appName"
$key = $null
for ($i = 0; $i -lt 12 -and -not $key; $i++) {
    $key = az rest --method post --url "https://management.azure.com$siteId/host/default/listkeys?api-version=2024-04-01" --query "functionKeys.default" -o tsv 2>$null
    if (-not $key) { Start-Sleep -Seconds 10 }
}
$state = [pscustomobject]@{ suffix = $state.suffix; functionApp = $appName; url = $url; functionKey = $key; subscriptionId = $SubscriptionId; resourceGroup = $ResourceGroup }
$state | ConvertTo-Json | Out-File -Encoding utf8 $statePath
Write-Host "Deployed: $url/api/health   (function key in .deploy/azure.local.json)"
