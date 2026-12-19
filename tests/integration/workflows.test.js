import { prisma, disconnect } from "../../src/db.js";
import { cancelOrder, createOrder } from "../../src/services/orderService.js";
import { addReview, completeOrder, dispatchOrder, prepareOrder, recordPayment } from "../../src/services/commerceService.js";
import jwt from "jsonwebtoken";
import request from "supertest";
import app from "../../src/app.js";

describe("order payment, fulfillment, and review workflows",()=>{
 let customer,address,store,warehouse,product,employee,warehouseWorker,storeStock,warehouseStock;
 beforeAll(async()=>{
  customer=await prisma.customer.findUnique({where:{email:"customer@tails.test"}});
  address=await prisma.customerAddress.findFirst({where:{customerId:customer.id,isDefault:true}});
  store=await prisma.storeLocation.findFirst({where:{name:"Київ — Поділ",type:"store"}});
  warehouse=await prisma.storeLocation.findFirst({where:{type:"warehouse"}});
  product=await prisma.product.findUnique({where:{sku:"TAILS-019"}});
  employee=await prisma.employee.findUnique({where:{email:"sales_assistant@tails.test"}});
  warehouseWorker=await prisma.employee.findUnique({where:{email:"warehouse_worker@tails.test"}});
  storeStock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:product.id}}});
  warehouseStock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});
 });
 afterAll(async()=>{
  await prisma.inventory.update({where:{locationId_productId:{locationId:store.id,productId:product.id}},data:{quantityOnHand:storeStock.quantityOnHand,quantityReserved:storeStock.quantityReserved}});
  await prisma.inventory.update({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}},data:{quantityOnHand:warehouseStock.quantityOnHand,quantityReserved:warehouseStock.quantityReserved}});
  await disconnect();
 });
 test("only allows a review after pickup completion and records a payment attempt",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]});
  const item=order.items[0];
  await expect(addReview(String(customer.id),String(item.id),5,"Ранній відгук")).rejects.toMatchObject({status:403});
  await recordPayment(String(order.id),{method:"cash",status:"paid",amount:Number(order.totalAmount)});
  await expect(recordPayment(String(order.id),{method:"cash",status:"paid",amount:Number(order.totalAmount)})).rejects.toMatchObject({status:409});
  await prepareOrder(String(order.id),String(employee.id));
  await completeOrder(String(order.id),String(employee.id));
  const review=await addReview(String(customer.id),String(item.id),5,"Після видачі");
  expect(review.rating).toBe(5);
  await expect(addReview(String(customer.id),String(item.id),4,"Дубль")).rejects.toMatchObject({code:"P2002"});
  await prisma.order.delete({where:{id:order.id}});
 });
 test("dispatches delivery stock once even after completion",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(warehouse.id),addressId:String(address.id),channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  expect(order.shippingCity).toBe(address.city);expect(order.shippingStreet).toBe(address.street);expect(order.shippingBuilding).toBe(address.building);expect(order.shippingPostalCode).toBe(address.postalCode);
  const originalStreet=address.street;await prisma.customerAddress.update({where:{id:address.id},data:{street:"Змінена вулиця"}});const historical=await prisma.order.findUnique({where:{id:order.id}});expect(historical.shippingStreet).toBe(originalStreet);await prisma.customerAddress.update({where:{id:address.id},data:{street:originalStreet}});
  await expect(recordPayment(String(order.id),{method:"cash",status:"paid",amount:Number(order.totalAmount)})).rejects.toMatchObject({status:400});
  await recordPayment(String(order.id),{method:"online_card",status:"paid",amount:Number(order.totalAmount)});
  await expect(completeOrder(String(order.id),String(warehouseWorker.id))).rejects.toMatchObject({status:409});
  await dispatchOrder(String(order.id),String(warehouseWorker.id));
  let stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});
  expect(stock.quantityOnHand).toBe(warehouseStock.quantityOnHand-1);
  expect(stock.quantityReserved).toBe(warehouseStock.quantityReserved);
  const workerToken=jwt.sign({sub:String(warehouseWorker.id),kind:"employee",role:warehouseWorker.role,locationId:String(warehouseWorker.locationId)},process.env.JWT_SECRET);
  await request(app).post(`/api/orders/${order.id}/complete`).set("Authorization",`Bearer ${workerToken}`).expect(200);
  stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});
  expect(stock.quantityOnHand).toBe(warehouseStock.quantityOnHand-1);
  await prisma.order.delete({where:{id:order.id}});
 });
 test("cancelling a paid delivery releases its reservation and marks payment refunded",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(warehouse.id),addressId:String(address.id),channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  await recordPayment(String(order.id),{method:"online_card",status:"paid",amount:Number(order.totalAmount)});
  await cancelOrder(String(order.id));
  expect(await prisma.payment.count({where:{orderId:order.id,status:"refunded"}})).toBe(1);
  const stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});expect(stock.quantityReserved).toBe(warehouseStock.quantityReserved);
  await prisma.order.delete({where:{id:order.id}});
 });
 test("serializes pickup preparation against cancellation",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]});
  await recordPayment(String(order.id),{method:"cash",status:"paid",amount:Number(order.totalAmount)});
  const [prepared,cancelled]=await Promise.allSettled([prepareOrder(String(order.id),String(employee.id)),cancelOrder(String(order.id))]);
  expect(prepared.status==="fulfilled"||cancelled.status==="fulfilled").toBe(true);
  const final=await prisma.order.findUnique({where:{id:order.id}});
  if(cancelled.status==="fulfilled")expect(final.status).toBe("cancelled");else expect(["paid","ready"]).toContain(final.status);
  const stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:product.id}}});expect(stock.quantityReserved).toBe(storeStock.quantityReserved+(final.status==="cancelled"?0:1));
  await prisma.order.delete({where:{id:order.id}});
 });
 test("serializes dispatch against delivery completion without double-decrementing stock",async()=>{
  const before=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});
  const order=await createOrder({customerId:String(customer.id),locationId:String(warehouse.id),addressId:String(address.id),channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  await recordPayment(String(order.id),{method:"online_card",status:"paid",amount:Number(order.totalAmount)});
  const [dispatched,completed]=await Promise.allSettled([dispatchOrder(String(order.id),String(warehouseWorker.id)),completeOrder(String(order.id),String(warehouseWorker.id))]);
  expect(dispatched.status==="fulfilled"||completed.status==="fulfilled").toBe(true);
  const final=await prisma.order.findUnique({where:{id:order.id}});if(completed.status==="fulfilled")expect(final.status).toBe("completed");else expect(final.status).toBe("shipped");
  const stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:product.id}}});expect(stock.quantityOnHand).toBe(before.quantityOnHand-1);expect(stock.quantityReserved).toBe(before.quantityReserved);
  expect(await prisma.stockMovement.count({where:{reference:`ORDER-${order.id}`,type:"sale"}})).toBe(1);
  await prisma.order.delete({where:{id:order.id}});
 });
 test("customer cannot report a successful payment without trusted confirmation",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  const customerToken=jwt.sign({sub:String(customer.id),kind:"customer"},process.env.JWT_SECRET);
  await request(app).post(`/api/orders/${order.id}/payments`).set("Authorization",`Bearer ${customerToken}`).send({method:"online_card",status:"paid",amount:Number(order.totalAmount)}).expect(403);
  expect(await prisma.payment.count({where:{orderId:order.id,status:"paid"}})).toBe(0);
  await prisma.order.delete({where:{id:order.id}});
 });
 test("sales staff cannot confirm payment for an order at another location",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(warehouse.id),addressId:String(address.id),channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  const token=jwt.sign({sub:String(employee.id),kind:"employee",role:employee.role,locationId:String(employee.locationId)},process.env.JWT_SECRET);
  await request(app).post(`/api/orders/${order.id}/payments`).set("Authorization",`Bearer ${token}`).send({method:"online_card",status:"paid",amount:Number(order.totalAmount)}).expect(403);
  expect(await prisma.payment.count({where:{orderId:order.id,status:"paid"}})).toBe(0);
  await cancelOrder(String(order.id));await prisma.order.delete({where:{id:order.id}});
 });
 test("fulfillment services reject inactive and wrong-role employees directly",async()=>{
  const sellerState={role:employee.role,isActive:employee.isActive};
  const workerState={role:warehouseWorker.role,isActive:warehouseWorker.isActive};
  let pickup,delivery;
  try {
   pickup=await createOrder({customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]});
   await recordPayment(String(pickup.id),{method:"cash",status:"paid",amount:Number(pickup.totalAmount)});
   await prisma.employee.update({where:{id:employee.id},data:{isActive:false}});
   await expect(prepareOrder(String(pickup.id),String(employee.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:employee.id},data:{...sellerState,isActive:true,role:"warehouse_worker"}});
   await expect(prepareOrder(String(pickup.id),String(employee.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:employee.id},data:sellerState});
   await prepareOrder(String(pickup.id),String(employee.id));
   await prisma.employee.update({where:{id:employee.id},data:{isActive:false}});
   await expect(completeOrder(String(pickup.id),String(employee.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:employee.id},data:{...sellerState,isActive:true,role:"warehouse_worker"}});
   await expect(completeOrder(String(pickup.id),String(employee.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:employee.id},data:sellerState});
   await completeOrder(String(pickup.id),String(employee.id));
   delivery=await createOrder({customerId:String(customer.id),locationId:String(warehouse.id),addressId:String(address.id),channel:"online",fulfillment:"delivery",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
   await recordPayment(String(delivery.id),{method:"online_card",status:"paid",amount:Number(delivery.totalAmount)});
   await prisma.employee.update({where:{id:warehouseWorker.id},data:{isActive:false}});
   await expect(dispatchOrder(String(delivery.id),String(warehouseWorker.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:warehouseWorker.id},data:{...workerState,isActive:true,role:"sales_assistant"}});
   await expect(dispatchOrder(String(delivery.id),String(warehouseWorker.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:warehouseWorker.id},data:workerState});
   await dispatchOrder(String(delivery.id),String(warehouseWorker.id));
   await prisma.employee.update({where:{id:warehouseWorker.id},data:{isActive:false}});
   await expect(completeOrder(String(delivery.id),String(warehouseWorker.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:warehouseWorker.id},data:{...workerState,isActive:true,role:"sales_assistant"}});
   await expect(completeOrder(String(delivery.id),String(warehouseWorker.id))).rejects.toMatchObject({status:403});
   await prisma.employee.update({where:{id:warehouseWorker.id},data:workerState});
   await completeOrder(String(delivery.id),String(warehouseWorker.id));
  } finally {
   try {
    await prisma.$transaction([
     prisma.employee.update({where:{id:employee.id},data:sellerState}),
     prisma.employee.update({where:{id:warehouseWorker.id},data:workerState})
    ]);
   } finally {
    const orderIds=[pickup?.id,delivery?.id].filter(Boolean);
     if(orderIds.length){
      const references=orderIds.map(id=>`ORDER-${id}`);
      await prisma.$transaction([
       prisma.stockMovement.deleteMany({where:{reference:{in:references}}}),
       prisma.order.deleteMany({where:{id:{in:orderIds}}})
      ]);
     }
   }
  }
   const references=[pickup?.id,delivery?.id].filter(Boolean).map(id=>`ORDER-${id}`);
   expect(await prisma.stockMovement.count({where:{reference:{in:references}}})).toBe(0);
 });
});
