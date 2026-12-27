export function isCustomerCatalogMerchant(merchant) {
    return merchant?.status === 'active' && merchant.sampleData === false;
}
