export const defaultCustomerCategories = [
    { id: 'promotions', name: 'Promotions', kind: 'special', image: 'assets/merchant-wings.jpg', vendorTypes: ['Restaurant', 'Grocery', 'Retail', 'Pharmacy', 'Bar'] },
    { id: 'restaurant', name: 'Restaurant', kind: 'business', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'grocery', name: 'Grocery', kind: 'business', image: 'assets/grocery-basket.png', vendorTypes: ['Grocery', 'Groceries'] },
    { id: 'pharmacy', name: 'Pharmacy', kind: 'business', image: 'assets/green-pharmacy.png', vendorTypes: ['Pharmacy'] },
    { id: 'retail', name: 'Retail', kind: 'business', image: 'assets/shops.png', vendorTypes: ['Retail', 'Other'] },
    { id: 'bar', name: 'Bar', kind: 'business', image: 'assets/cosmopolitan-cocktail.png', vendorTypes: ['Bar'] },
    { id: 'fast-food', name: 'Fast Food', kind: 'cuisine', image: 'assets/merchant-fries.jpg', vendorTypes: ['Restaurant', 'Bar'] },
    { id: 'chicken', name: 'Chicken', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'burgers', name: 'Burgers', kind: 'cuisine', image: 'assets/merchant-burger.jpg', vendorTypes: ['Restaurant'] },
    { id: 'halal', name: 'Halal', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant', 'Grocery'] },
    { id: 'snacks', name: 'Snacks', kind: 'cuisine', image: 'assets/merchant-wings.jpg', vendorTypes: ['Restaurant', 'Grocery', 'Retail'] },
    { id: 'grill', name: 'Grill', kind: 'cuisine', image: 'assets/merchant-wings.jpg', vendorTypes: ['Restaurant'] },
    { id: 'pizza', name: 'Pizza', kind: 'cuisine', image: 'assets/merchant-pizza.jpg', vendorTypes: ['Restaurant'] },
    { id: 'local-food', name: 'Local Food', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'desserts', name: 'Desserts', kind: 'cuisine', image: 'assets/sweet-choco-donut.jpg', vendorTypes: ['Restaurant', 'Grocery'] },
    { id: 'tea-coffee', name: 'Tea & Coffee', kind: 'cuisine', image: 'assets/cosmopolitan-cocktail.png', vendorTypes: ['Restaurant', 'Grocery'] },
    { id: 'international', name: 'International', kind: 'cuisine', image: 'assets/healthy-garden-salad.jpg', vendorTypes: ['Restaurant'] },
    { id: 'indians', name: 'Indians', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'traditional', name: 'Traditional', kind: 'cuisine', image: 'assets/healthy-garden-salad.jpg', vendorTypes: ['Restaurant'] },
    { id: 'seafood', name: 'Seafood', kind: 'cuisine', image: 'assets/healthy-grilled-chicken.jpg', vendorTypes: ['Restaurant'] },
    { id: 'asian', name: 'Asian', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'italian', name: 'Italian', kind: 'cuisine', image: 'assets/merchant-pizza.jpg', vendorTypes: ['Restaurant'] },
    { id: 'chinese', name: 'Chinese', kind: 'cuisine', image: 'assets/chicken-biryani.png', vendorTypes: ['Restaurant'] },
    { id: 'alcohol', name: 'Alcohol', kind: 'cuisine', image: 'assets/cosmopolitan-cocktail.png', vendorTypes: ['Bar'] },
    { id: 'pasta', name: 'Pasta', kind: 'cuisine', image: 'assets/merchant-pizza.jpg', vendorTypes: ['Restaurant'] },
    { id: 'bakery', name: 'Bakery', kind: 'cuisine', image: 'assets/sweet-vanilla-cupcakes.jpg', vendorTypes: ['Restaurant', 'Grocery'] },
    { id: 'kebab', name: 'Kebab', kind: 'cuisine', image: 'assets/merchant-wings.jpg', vendorTypes: ['Restaurant'] },
    { id: 'mexican', name: 'Mexican', kind: 'cuisine', image: 'assets/merchant-wings.jpg', vendorTypes: ['Restaurant'] }
];

export function buildDefaultCustomerCategories() {
    return defaultCustomerCategories.map((category, index) => ({
        ...category,
        nameKey: category.name.toLocaleLowerCase(),
        active: true,
        order: index
    }));
}
