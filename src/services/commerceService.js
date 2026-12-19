import { prisma } from "../db.js";
import { AppError } from "../utils/errors.js";
export async function recordPayment(orderId, {method,status,amount,providerReference}) {
 if (!["pending","paid","failed"].includes(status)) throw new AppError(400,"Недійсний статус платежу.");
 if (!["online_card","cash","card_terminal"].includes(method)) throw new AppError(400,"Недійсний спосіб оплати.");
 return prisma.$transaction(async tx => {
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${BigInt(orderId)} FOR UPDATE`;
  const order = await tx.order.findUnique({where:{id:BigInt(orderId)}});
  if (!order) throw new AppError(404,"Замовлення не знайдено.");
  if(order.status!=="pending")throw new AppError(409,"Оплату можна зареєструвати лише для неоплаченого активного замовлення.");
  if(order.fulfillment==="delivery"&&method!=="online_card")throw new AppError(400,"Для доставки доступна лише оплата карткою онлайн.");
  if(order.fulfillment==="in_store"&&! ["cash","card_terminal"].includes(method))throw new AppError(400,"Для покупки у магазині доступні готівка або термінал.");
  if(order.fulfillment==="pickup"&&! ["online_card","cash","card_terminal"].includes(method))throw new AppError(400,"Недопустимий спосіб оплати для самовивозу.");
  if (Number(amount) !== Number(order.totalAmount)) throw new AppError(400,"Сума платежу не збігається із сумою замовлення.");
  const firstPayment=await tx.payment.findFirst({where:{orderId:order.id},orderBy:{id:"asc"}});
  if(firstPayment&&firstPayment.method!==method)throw new AppError(400,"Спосіб оплати має збігатися з обраним під час оформлення замовлення.");
  if(status==="paid"&&await tx.payment.findFirst({where:{orderId:order.id,status:"paid"}}))throw new AppError(409,"Для замовлення вже є успішний платіж.");
  const payment=await tx.payment.create({data:{orderId:order.id,method,status,amount,providerReference}});
  if(status==="paid") await tx.order.update({where:{id:order.id},data:{status:"paid"}});
  return payment;
 });
}
export async function completeOrder(orderId, employeeId) {
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${BigInt(orderId)} FOR UPDATE`;
  const order=await tx.order.findUnique({where:{id:BigInt(orderId)},include:{items:true}});
  if(!order || !["paid","processing","ready","shipped"].includes(order.status)) throw new AppError(409,"Замовлення не готове до завершення.");
  if(order.fulfillment==="delivery"&&order.status!=="shipped")throw new AppError(409,"Доставку можна завершити лише після відправлення.");
  if(order.fulfillment==="pickup" && order.status!=="ready") throw new AppError(409,"Самовивіз можна видати лише зі статусом готовності.");
  const employee=await tx.employee.findUnique({where:{id:BigInt(employeeId)}});
  if(!employee?.isActive) throw new AppError(403,"Обліковий запис працівника неактивний.");
  if(employee.locationId!==order.locationId) throw new AppError(403,"Працівник не закріплений за точкою завершення.");
  const allowedRole=order.fulfillment==="delivery"?"warehouse_worker":"sales_assistant";
  if(employee.role!=="admin"&&employee.role!==allowedRole) throw new AppError(403,"Роль працівника не дозволяє завершити цей тип замовлення.");
  if(order.channel==="online" && order.status!=="shipped") for(const i of order.items){
   const changed=await tx.$executeRaw`UPDATE inventory SET quantity_on_hand=quantity_on_hand-${i.quantity}, quantity_reserved=quantity_reserved-${i.quantity}, updated_at=now() WHERE location_id=${order.locationId} AND product_id=${i.productId} AND quantity_reserved >= ${i.quantity} AND quantity_on_hand >= ${i.quantity}`;
   if(!changed) throw new AppError(409,"Резерв товару не знайдено.");
   await tx.stockMovement.create({data:{locationId:order.locationId,productId:i.productId,employeeId:BigInt(employeeId),type:"sale",quantity:i.quantity,reference:`ORDER-${order.id}`}});
  }
  return tx.order.update({where:{id:order.id},data:{status:"completed",completedByEmployeeId:BigInt(employeeId)}});
 });
}
export async function addReview(customerId, orderItemId, rating, comment) {
 if(!Number.isInteger(rating)||rating<1||rating>5) throw new AppError(400,"Оцінка має бути цілим числом від 1 до 5.");
 const item=await prisma.orderItem.findUnique({where:{id:BigInt(orderItemId)},include:{order:true}});
 if(!item||item.order.customerId!==BigInt(customerId)||item.order.status!=="completed") throw new AppError(403,"Відгук доступний лише покупцеві після завершення замовлення.");
 return prisma.review.create({data:{customerId:BigInt(customerId),orderItemId:item.id,productId:item.productId,rating,comment}});
}
export async function prepareOrder(orderId, employeeId) {
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${BigInt(orderId)} FOR UPDATE`;
  const order=await tx.order.findUnique({where:{id:BigInt(orderId)}});
  if(!order||order.fulfillment!=="pickup"||order.status!=="paid") throw new AppError(409,"Лише оплачений самовивіз можна позначити готовим.");
  const employee=await tx.employee.findUnique({where:{id:BigInt(employeeId)}});
  if(!employee?.isActive) throw new AppError(403,"Обліковий запис працівника неактивний.");
  if(employee.locationId!==order.locationId) throw new AppError(403,"Працівник не закріплений за точкою видачі.");
  if(employee.role!=="admin"&&employee.role!=="sales_assistant") throw new AppError(403,"Підготувати самовивіз може адміністратор або продавець.");
  return tx.order.update({where:{id:order.id},data:{status:"ready"}});
 });
}
export async function dispatchOrder(orderId, employeeId) {
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${BigInt(orderId)} FOR UPDATE`;
  const order=await tx.order.findUnique({where:{id:BigInt(orderId)},include:{items:true}});
  if(!order||order.fulfillment!=="delivery"||!["paid","processing"].includes(order.status)) throw new AppError(409,"Замовлення не готове до відправлення.");
  const employee=await tx.employee.findUnique({where:{id:BigInt(employeeId)}});
  if(!employee?.isActive) throw new AppError(403,"Обліковий запис працівника неактивний.");
  if(employee.locationId!==order.locationId) throw new AppError(403,"Працівник не закріплений за складом відправлення.");
  if(employee.role!=="admin"&&employee.role!=="warehouse_worker") throw new AppError(403,"Відправити доставку може адміністратор або працівник складу.");
  for(const i of order.items){
   const changed=await tx.$executeRaw`UPDATE inventory SET quantity_on_hand=quantity_on_hand-${i.quantity},quantity_reserved=quantity_reserved-${i.quantity},updated_at=now() WHERE location_id=${order.locationId} AND product_id=${i.productId} AND quantity_reserved>=${i.quantity} AND quantity_on_hand>=${i.quantity}`;
   if(!changed) throw new AppError(409,"Резерв товару не знайдено.");
   await tx.stockMovement.create({data:{locationId:order.locationId,productId:i.productId,employeeId:BigInt(employeeId),type:"sale",quantity:i.quantity,reference:`ORDER-${order.id}`}});
  }
  return tx.order.update({where:{id:order.id},data:{status:"shipped"}});
 });
}


