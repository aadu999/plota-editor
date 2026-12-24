param location string = 'westeurope'
param prefix string = 'contoso'

resource vnet 'Microsoft.Network/virtualNetworks@2023-04-01' = {
  name: '${prefix}-vnet'
  location: location
  properties: {
    addressSpace: { addressPrefixes: [ '10.1.0.0/16' ] }
  }
}

resource appSubnet 'Microsoft.Network/virtualNetworks/subnets@2023-04-01' = {
  parent: vnet
  name: 'apps'
  properties: { addressPrefix: '10.1.1.0/24' }
}

resource plan 'Microsoft.Web/serverfarms@2022-09-01' = {
  name: '${prefix}-plan'
  location: location
  sku: { name: 'P1v3' }
}

resource web 'Microsoft.Web/sites@2022-09-01' = {
  name: '${prefix}-web'
  location: location
  kind: 'app'
  properties: {
    serverFarmId: plan.id
    virtualNetworkSubnetId: appSubnet.id
    siteConfig: {
      appSettings: [
        { name: 'COSMOS_ENDPOINT', value: cosmos.properties.documentEndpoint }
        { name: 'VAULT_URI', value: vault.properties.vaultUri }
      ]
    }
  }
}

resource func 'Microsoft.Web/sites@2022-09-01' = {
  name: '${prefix}-func'
  location: location
  kind: 'functionapp,linux'
  properties: {
    serverFarmId: plan.id
    virtualNetworkSubnetId: appSubnet.id
    siteConfig: {
      appSettings: [
        { name: 'AzureWebJobsStorage', value: 'DefaultEndpointsProtocol=https;AccountName=${storage.name}' }
        { name: 'SERVICEBUS', value: bus.properties.serviceBusEndpoint }
      ]
    }
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: '${prefix}store'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
}

resource cosmos 'Microsoft.DocumentDB/databaseAccounts@2023-04-15' = {
  name: '${prefix}-cosmos'
  location: location
  properties: { databaseAccountOfferType: 'Standard', locations: [ { locationName: location } ] }
}

resource bus 'Microsoft.ServiceBus/namespaces@2022-10-01-preview' = {
  name: '${prefix}-bus'
  location: location
  sku: { name: 'Standard' }
}

resource vault 'Microsoft.KeyVault/vaults@2023-02-01' = {
  name: '${prefix}-kv'
  location: location
  properties: { tenantId: subscription().tenantId, sku: { family: 'A', name: 'standard' } }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${prefix}-ai'
  location: location
  kind: 'web'
}
