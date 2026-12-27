export const defaultCustomerCategories = [
    { id: 'category-food', name: 'Food', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'category-groceries', name: 'Groceries', image: 'assets/grocery-basket.png', vendorTypes: ['Grocery', 'Groceries'] },
    { id: 'category-shops', name: 'Shops', image: 'assets/shops.png', vendorTypes: ['Retail', 'Other'] },
    { id: 'category-pharmacies', name: 'Pharmacies', image: 'assets/green-pharmacy.png', vendorTypes: ['Pharmacy'] },
    { id: 'category-packages', name: 'Packages', image: 'assets/logistics-delivery.png', vendorTypes: [] },
    { id: 'category-drinks', name: 'Drinks', image: 'assets/cosmopolitan-cocktail.png', vendorTypes: ['Bar'] }
];

export function buildDefaultCustomerCategories() {
    return defaultCustomerCategories.map((category, index) => ({
        ...category,
        nameKey: category.name.toLocaleLowerCase(),
        active: true,
        order: index
    }));
}
