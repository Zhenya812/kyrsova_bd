import { AppError } from "./errors.js";
const allowed = {
  delivery: ["online_card"],
  pickup: ["online_card", "cash", "card_terminal"],
  in_store: ["cash", "card_terminal"]
};
export function validateOrderShape({ channel, fulfillment, paymentMethod, items }) {
  if (!Array.isArray(items) || !items.length) throw new AppError(400, "Замовлення має містити товари.");
  if (![ ["online", "delivery"], ["online", "pickup"], ["store", "in_store"] ].some(([c, f]) => c === channel && f === fulfillment)) throw new AppError(400, "Недопустиме поєднання каналу та отримання.");
  if (!allowed[fulfillment]?.includes(paymentMethod)) throw new AppError(400, "Недопустимий спосіб оплати для отримання.");
  const normalized = new Map();
  for (const item of items) {
    const qty = Number(item.quantity);
    if (!Number.isInteger(qty) || qty < 1) throw new AppError(400, "Кількість має бути додатним цілим числом.");
    normalized.set(String(item.productId), (normalized.get(String(item.productId)) ?? 0) + qty);
  }
  return normalized;
}
