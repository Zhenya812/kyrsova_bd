import { prisma } from "../db.js";
import { AppError } from "../utils/errors.js";

import { validateOrderShape } from "../utils/orderValidation.js";
export async function createOrder(input, actor = {}) {
  const { customerId, locationId, addressId, channel, fulfillment, paymentMethod, items, promoCode } = input;
  if (channel === "online" && !customerId) throw new AppError(400, "Для онлайн-замовлення потрібен покупець.");
  const normalized = validateOrderShape({ channel, fulfillment, paymentMethod, items });
  if (channel === "store" && addressId) throw new AppError(400, "Для фізичного продажу адреса доставки не потрібна.");
  const locId = BigInt(locationId);
  return prisma.$transaction(async tx => {
    const location = await tx.storeLocation.findUnique({ where: { id: locId } });
    if (!location || (fulfillment === "delivery" && location.type !== "warehouse") || (fulfillment !== "delivery" && location.type !== "store")) throw new AppError(400, "Невірна точка відвантаження.");
    if (channel === "store" && !actor.employeeId) throw new AppError(403, "Фізичний продаж має оформлювати працівник магазину.");
    if (actor.employeeId) {
      const employee = await tx.employee.findUnique({ where: { id: BigInt(actor.employeeId) } });
      if (!employee?.isActive || employee.locationId !== locId) throw new AppError(403, "Працівник може оформлювати операції лише у своїй активній точці.");
      if (channel === "store" && !["admin", "sales_assistant"].includes(employee.role)) throw new AppError(403, "Фізичний продаж доступний адміністратору або продавцю.");
    }
    if (channel === "online" && customerId) {
      const customer = await tx.customer.findFirst({ where: { id: BigInt(customerId), deletedAt: null } });
      if (!customer) throw new AppError(404, "Покупця не знайдено.");
    }
    if (fulfillment === "delivery" && !addressId) throw new AppError(400, "Для доставки потрібна адреса.");
    let shippingAddress = null;
    if (addressId && customerId) {
      const addr = await tx.customerAddress.findFirst({ where: { id: BigInt(addressId), customerId: BigInt(customerId) } });
      if (!addr) throw new AppError(400, "Адреса не належить покупцеві.");
      shippingAddress = addr;
    }
    const ids = [...normalized.keys()].map(BigInt);
    const products = await tx.product.findMany({ where: { id: { in: ids }, isActive: true } });
    if (products.length !== ids.length) throw new AppError(400, "Один або кілька товарів відсутні або неактивні.");
    const productMap = new Map(products.map(p => [String(p.id), p]));
    const rows = [];
    let subtotal = 0;
    for (const [id, quantity] of normalized) {
      const p = productMap.get(id);
      const price = Number(p.price);
      const lineTotal = Math.round(price * quantity * 100) / 100;
      subtotal += lineTotal;
      rows.push({ productId: BigInt(id), productName: p.name, quantity, unitPrice: price, lineTotal });
      if (channel === "online") {
        const updated = await tx.$executeRaw`UPDATE inventory SET quantity_reserved = quantity_reserved + ${quantity}, updated_at = now() WHERE location_id = ${locId} AND product_id = ${BigInt(id)} AND quantity_on_hand - quantity_reserved >= ${quantity}`;
        if (!updated) throw new AppError(409, `Недостатній доступний залишок товару ${p.sku}.`);
      } else {
        const updated = await tx.$executeRaw`UPDATE inventory SET quantity_on_hand = quantity_on_hand - ${quantity}, updated_at = now() WHERE location_id = ${locId} AND product_id = ${BigInt(id)} AND quantity_on_hand - quantity_reserved >= ${quantity}`;
        if (!updated) throw new AppError(409, `Недостатній доступний залишок товару ${p.sku}.`);
      }
    }
    let discount = 0;
    let promo = null;
    if (promoCode) {
      promo = await tx.promoCode.findUnique({ where: { code: String(promoCode).toUpperCase() } });
      const now = new Date();
      if (!promo || !promo.isActive || promo.startsAt > now || (promo.expiresAt && promo.expiresAt < now) || subtotal < Number(promo.minimumAmount) || (promo.usageLimit !== null && promo.usedCount >= promo.usageLimit)) throw new AppError(400, "Промокод недійсний або його умови не виконані.");
      discount = Math.min(Number(promo.discountAmount), subtotal);
      const claimed = await tx.$executeRaw`UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ${promo.id} AND is_active = true AND (usage_limit IS NULL OR used_count < usage_limit) AND starts_at <= now() AND (expires_at IS NULL OR expires_at >= now())`;
      if (!claimed) throw new AppError(409, "Ліміт використання промокоду вичерпано.");
    }
    const order = await tx.order.create({
      data: { customerId: customerId ? BigInt(customerId) : null, locationId: locId, addressId: addressId ? BigInt(addressId) : null, shippingCity: shippingAddress?.city, shippingStreet: shippingAddress?.street, shippingBuilding: shippingAddress?.building, shippingApartment: shippingAddress?.apartment, shippingPostalCode: shippingAddress?.postalCode, promoCodeId: promo?.id ?? null, createdByEmployeeId: actor.employeeId ? BigInt(actor.employeeId) : null, channel, fulfillment, status: "pending", subtotal, discountAmount: discount, totalAmount: subtotal - discount, items: { create: rows } },
      include: { items: { include: { product: true } }, location: true }
    });
    await tx.payment.create({ data: { orderId: order.id, method: paymentMethod, amount: order.totalAmount, status: "pending" } });
    if (channel === "store") {
      for (const row of rows) await tx.stockMovement.create({ data: { locationId: locId, productId: row.productId, employeeId: actor.employeeId ? BigInt(actor.employeeId) : null, type: "sale", quantity: row.quantity, reference: `ORDER-${order.id}` } });
    }
    return order;
  }, { isolationLevel: "Serializable" });
}

export async function cancelOrder(orderId, actor = {}) {
 return prisma.$transaction(async tx => {
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${BigInt(orderId)} FOR UPDATE`;
  const order = await tx.order.findUnique({ where:{id:BigInt(orderId)}, include:{items:true} });
  if (!order || ["completed","cancelled","shipped"].includes(order.status)) throw new AppError(409,"Замовлення неможливо скасувати.");
  if (order.channel === "online" && ["pending","paid","processing","ready"].includes(order.status)) {
   for (const item of order.items) {
    const released=await tx.$executeRaw`UPDATE inventory SET quantity_reserved = quantity_reserved - ${item.quantity}, updated_at=now() WHERE location_id=${order.locationId} AND product_id=${item.productId} AND quantity_reserved >= ${item.quantity}`;
    if(!released)throw new AppError(409,"Резерв товару не знайдено.");
   }
  }
  if (order.channel === "store") {
   for (const item of order.items) {
    const restored=await tx.$executeRaw`UPDATE inventory SET quantity_on_hand=quantity_on_hand+${item.quantity},updated_at=now() WHERE location_id=${order.locationId} AND product_id=${item.productId}`;
    if(!restored)throw new AppError(409,"Залишок товару для повернення не знайдено.");
    await tx.stockMovement.create({data:{locationId:order.locationId,productId:item.productId,employeeId:actor.employeeId?BigInt(actor.employeeId):null,type:"return",quantity:item.quantity,reference:`ORDER-${order.id}`,note:"Повернення товару після скасування продажу"}});
   }
  }
  await tx.payment.updateMany({where:{orderId:order.id,status:"paid"},data:{status:"refunded"}});
  await tx.payment.updateMany({where:{orderId:order.id,status:"pending"},data:{status:"failed"}});
  return tx.order.update({where:{id:order.id},data:{status:"cancelled"}});
 },{isolationLevel:"Serializable"});
}



