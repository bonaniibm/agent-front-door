// Agent Front Door API: Azure Functions Flex Consumption (Node 22), identity-based storage, no App Insights.
// Cost at demo volume is close to zero: Flex bills per execution; the storage account holds the package and host state.

@description('Location for all resources.')
param location string = resourceGroup().location

@description('Suffix for globally unique names.')
param suffix string

@description('Dataverse environment URL, e.g. https://org.crm.dynamics.com')
param dataverseUrl string

@description('Entra tenant of the Dataverse environment.')
param dataverseTenantId string

@description('Client id of the app registration that is an application user in Dataverse.')
param dataverseClientId string

@secure()
@description('Client secret of that app registration.')
param dataverseClientSecret string

@secure()
@description('PKCS8 PEM (newlines as \\n) of the ES256 key that signs mandates.')
param signingKey string

@description('Browser origin allowed to call the API (the Assistant Arena).')
param corsOrigin string = 'http://localhost:5173'

var storageName = 'stafd${suffix}'
var appName = 'func-afd-${suffix}'
var containerName = 'app-package'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
  }
  resource blob 'blobServices' = {
    name: 'default'
    resource container 'containers' = {
      name: containerName
    }
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'plan-afd-${suffix}'
  location: location
  kind: 'functionapp'
  sku: {
    tier: 'FlexConsumption'
    name: 'FC1'
  }
  properties: {
    reserved: true
  }
}

resource app 'Microsoft.Web/sites@2024-04-01' = {
  name: appName
  location: location
  kind: 'functionapp,linux'
  tags: { project: 'agent-front-door' }
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      cors: { allowedOrigins: [ corsOrigin ] }
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'DATAVERSE_URL', value: dataverseUrl }
        { name: 'DATAVERSE_TENANT_ID', value: dataverseTenantId }
        { name: 'DATAVERSE_CLIENT_ID', value: dataverseClientId }
        { name: 'DATAVERSE_CLIENT_SECRET', value: dataverseClientSecret }
        { name: 'AFD_SIGNING_KEY', value: signingKey }
        { name: 'AFD_PUBLIC_URL', value: 'https://${appName}.azurewebsites.net' }
      ]
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${containerName}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: 40
        instanceMemoryMB: 512
      }
      runtime: {
        name: 'node'
        version: '22'
      }
    }
  }
}

// Function host and package storage through the app's managed identity (no keys).
var roles = {
  blobOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  queueContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  tableContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
}

resource roleAssignments 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for r in items(roles): {
  name: guid(storage.id, app.id, r.value)
  scope: storage
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', r.value)
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
  }
}]

output functionAppName string = app.name
output url string = 'https://${app.properties.defaultHostName}'
