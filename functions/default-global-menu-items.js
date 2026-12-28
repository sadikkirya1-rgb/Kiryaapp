export const defaultGlobalMenuItems = [
    {
        id: 'chicken-and-chips',
        name: 'Chicken & Chips',
        category: 'Chicken',
        description: 'Crispy seasoned chicken served with golden chips.',
        image: 'assets/merchant-wings.jpg',
        suggestedPrice: 18000,
        addons: [
            { id: 'coleslaw', name: 'Coleslaw', price: 3000, required: false },
            { id: 'extra-chips', name: 'Extra chips', price: 4000, required: false }
        ]
    },
    {
        id: 'beef-burger',
        name: 'Beef Burger',
        category: 'Burgers',
        description: 'A juicy beef burger with fresh toppings and a toasted bun.',
        image: 'assets/merchant-burger.jpg',
        suggestedPrice: 16000,
        addons: [
            { id: 'cheese', name: 'Cheese', price: 2000, required: false },
            { id: 'extra-patty', name: 'Extra patty', price: 7000, required: false }
        ]
    },
    {
        id: 'chicken-burger',
        name: 'Chicken Burger',
        category: 'Burgers',
        description: 'Crispy chicken, fresh vegetables, and sauce in a soft bun.',
        image: 'assets/merchant-burger.jpg',
        suggestedPrice: 15000,
        addons: [
            { id: 'cheese', name: 'Cheese', price: 2000, required: false },
            { id: 'chilli-sauce', name: 'Chilli sauce', price: 1000, required: false }
        ]
    },
    {
        id: 'chips',
        name: 'Chips',
        category: 'Fast Food',
        description: 'Hot and crispy golden chips.',
        image: 'assets/merchant-fries.jpg',
        suggestedPrice: 8000,
        addons: [
            { id: 'ketchup', name: 'Ketchup', price: 500, required: false },
            { id: 'cheese-sauce', name: 'Cheese sauce', price: 2500, required: false }
        ]
    },
    {
        id: 'fried-chicken',
        name: 'Fried Chicken',
        category: 'Chicken',
        description: 'Crunchy fried chicken pieces with a savory seasoning.',
        image: 'assets/merchant-wings.jpg',
        suggestedPrice: 12000,
        addons: [
            { id: 'extra-piece', name: 'Extra piece', price: 6000, required: false },
            { id: 'hot-sauce', name: 'Hot sauce', price: 1000, required: false }
        ]
    },
    {
        id: 'chicken-wrap',
        name: 'Chicken Wrap',
        category: 'Fast Food',
        description: 'Grilled or crispy chicken wrapped with vegetables and sauce.',
        image: 'assets/merchant-wings.jpg',
        suggestedPrice: 14000,
        addons: [
            { id: 'extra-sauce', name: 'Extra sauce', price: 1000, required: false },
            { id: 'cheese', name: 'Cheese', price: 2000, required: false }
        ]
    },
    {
        id: 'pizza-slice',
        name: 'Pizza Slice',
        category: 'Pizza',
        description: 'A hot slice topped with cheese and savory ingredients.',
        image: 'assets/merchant-pizza.jpg',
        suggestedPrice: 12000,
        addons: [
            { id: 'extra-cheese', name: 'Extra cheese', price: 2500, required: false },
            { id: 'chilli-oil', name: 'Chilli oil', price: 1000, required: false }
        ]
    },
    {
        id: 'soft-drink',
        name: 'Soda',
        category: 'Tea & Coffee',
        description: 'A chilled carbonated soft drink.',
        image: 'assets/merchant-drink.jpg',
        suggestedPrice: 3000,
        addons: []
    }
];
