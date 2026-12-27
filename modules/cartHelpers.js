export function formatCurrency(value) {
  return `UGX ${Number(value || 0).toFixed(2)}`;
}

export function getCartItemUnitPrice(item) {
  const basePrice = Number(item.basePrice || 0);
  const addonPrice = Array.isArray(item.addons)
    ? item.addons.reduce((sum, addon) => sum + Number(addon.price || 0), 0)
    : 0;
  return basePrice + addonPrice;
}

export function getCartItemTotal(item) {
  return getCartItemUnitPrice(item) * Number(item.quantity || 1);
}

export function computeCartSummary(cart) {
  const summary = {
    itemCount: 0,
    subtotal: 0,
    total: 0,
  };

  cart.forEach((item) => {
    const lineTotal = getCartItemTotal(item);
    summary.itemCount += Number(item.quantity || 1);
    summary.subtotal += lineTotal;
  });

  summary.total = summary.subtotal;
  return summary;
}
