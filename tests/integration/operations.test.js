import jwt from "jsonwebtoken";
import request from "supertest";
import app from "../../src/app.js";
import { prisma, disconnect } from "../../src/db.js";
import { cancelOrder, createOrder } from "../../src/services/orderService.js";
import { completeOrder } from "../../src/services/commerceService.js";

describe("discounts, store sales, stock transfers, and reports",()=>{
 let customer,address,store,warehouse,employee,warehouseWorker,admin,productA,productB,storeStock,warehouseStock;
 const tokenFor=user=>jwt.sign({sub:String(user.id),kind:"employee",role:user.role,locationId:String(user.locationId)},process.env.JWT_SECRET);
 beforeAll(async()=>{
  customer=await prisma.customer.findUnique({where:{email:"customer@tails.test"}});
  address=await prisma.customerAddress.findFirst({where:{customerId:customer.id,isDefault:true}});
  store=await prisma.storeLocation.findFirst({where:{name:"Київ — Поділ",type:"store"}});warehouse=await prisma.storeLocation.findFirst({where:{type:"warehouse"}});
  employee=await prisma.employee.findUnique({where:{email:"sales_assistant@tails.test"}});warehouseWorker=await prisma.employee.findUnique({where:{email:"warehouse_worker@tails.test"}});admin=await prisma.employee.findUnique({where:{email:"admin@tails.test"}});
  productA=await prisma.product.findUnique({where:{sku:"TAILS-018"}});productB=await prisma.product.findUnique({where:{sku:"TAILS-020"}});
  storeStock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:productA.id}}});warehouseStock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:productA.id}}});
 });
 afterAll(async()=>{
  await prisma.inventory.update({where:{locationId_productId:{locationId:store.id,productId:productA.id}},data:{quantityOnHand:storeStock.quantityOnHand,quantityReserved:storeStock.quantityReserved}});
  await prisma.inventory.update({where:{locationId_productId:{locationId:warehouse.id,productId:productA.id}},data:{quantityOnHand:warehouseStock.quantityOnHand,quantityReserved:warehouseStock.quantityReserved}});
  await disconnect();
 });
 test("creates a cashless anonymous in-store sale and enforces location roles",async()=>{
  const saleInput={locationId:String(store.id),paymentMethod:"card_terminal",items:[{productId:String(productA.id),quantity:1}]};
  await request(app).post("/api/orders/store").set("Authorization",`Bearer ${tokenFor(employee)}`).send({...saleInput,addressId:String(address.id)}).expect(400);
  await expect(createOrder({...saleInput,addressId:String(address.id),channel:"store",fulfillment:"in_store"},{employeeId:String(employee.id)})).rejects.toMatchObject({status:400});
  const response=await request(app).post("/api/orders/store").set("Authorization",`Bearer ${tokenFor(employee)}`).send(saleInput).expect(201);
  expect(response.body.customerId).toBeNull();
  expect(response.body.channel).toBe("store");
  await prisma.order.delete({where:{id:BigInt(response.body.id)}});
  await request(app).post("/api/inventory/receipt").set("Authorization",`Bearer ${tokenFor(employee)}`).send({locationId:String(store.id),productId:String(productA.id),quantity:1}).expect(403);
  await request(app).post("/api/inventory/receipt").set("Authorization",`Bearer ${tokenFor(warehouseWorker)}`).send({locationId:String(store.id),productId:String(productA.id),quantity:1}).expect(403);
 });
 test("cancels an in-store sale with an authorized employee and restores its stock",async()=>{
  const before=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:productA.id}}});
  const created=await request(app).post("/api/orders/store").set("Authorization",`Bearer ${tokenFor(employee)}`).send({locationId:String(store.id),paymentMethod:"cash",items:[{productId:String(productA.id),quantity:1}]}).expect(201);
  let stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:productA.id}}});expect(stock.quantityOnHand).toBe(before.quantityOnHand-1);
  await request(app).post(`/api/orders/${created.body.id}/cancel`).set("Authorization",`Bearer ${tokenFor(warehouseWorker)}`).expect(403);
  await request(app).post(`/api/orders/${created.body.id}/cancel`).set("Authorization",`Bearer ${tokenFor(employee)}`).expect(200);
  stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:store.id,productId:productA.id}}});expect(stock.quantityOnHand).toBe(before.quantityOnHand);
  expect(await prisma.stockMovement.count({where:{reference:`ORDER-${created.body.id}`,type:"return"}})).toBe(1);
  await prisma.order.delete({where:{id:BigInt(created.body.id)}});
 });
 test("rejects staff tokens after the account has been disabled",async()=>{
  const token=tokenFor(employee);
  await prisma.employee.update({where:{id:employee.id},data:{isActive:false}});
  try { await request(app).get("/api/reports/monthly-revenue").set("Authorization",`Bearer ${token}`).expect(401); }
  finally { await prisma.employee.update({where:{id:employee.id},data:{isActive:true}}); }
 });
 test("applies a fixed promo amount and rejects an unknown code",async()=>{
  const before=await prisma.order.count();
  const input={customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"online_card",items:[{productId:String(productB.id),quantity:2}],promoCode:"TAILS100"};
  const order=await createOrder(input);
  expect(Number(order.discountAmount)).toBe(100);
  expect(Number(order.totalAmount)).toBe(Number(order.subtotal)-100);
  await cancelOrder(String(order.id));await prisma.order.delete({where:{id:order.id}});
  await expect(createOrder({...input,promoCode:"NO-SUCH-CODE"})).rejects.toMatchObject({status:400});
  expect(await prisma.order.count()).toBe(before);
 });
 test("moves stock through a role-protected endpoint and writes paired journal rows",async()=>{
  const before=await prisma.stockMovement.count({where:{reference:{startsWith:"TRANSFER-"}}});
  await request(app).post("/api/inventory/transfer").set("Authorization",`Bearer ${tokenFor(warehouseWorker)}`).send({fromLocationId:String(warehouse.id),toLocationId:String(store.id),productId:String(productA.id),quantity:1}).expect(201);
  await request(app).post("/api/inventory/transfer").set("Authorization",`Bearer ${tokenFor(warehouseWorker)}`).send({fromLocationId:String(store.id),toLocationId:String(warehouse.id),productId:String(productA.id),quantity:1}).expect(403);
  expect(await prisma.stockMovement.count({where:{reference:{startsWith:"TRANSFER-"}}})).toBeGreaterThan(before);
  const restored=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:warehouse.id,productId:productA.id}}});
  expect(restored.quantityOnHand).toBe(warehouseStock.quantityOnHand-1);
 });
 test("blocks invalid completion and exposes analytical report rows to admins",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(store.id),channel:"online",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:String(productA.id),quantity:1}]});
  await expect(completeOrder(String(order.id),String(employee.id))).rejects.toMatchObject({status:409});
  await cancelOrder(String(order.id));await prisma.order.delete({where:{id:order.id}});
  const token=tokenFor(admin);
  const monthly=await request(app).get("/api/reports/monthly-revenue").set("Authorization",`Bearer ${token}`).expect(200);
  expect(Array.isArray(monthly.body)).toBe(true);
  const top=await request(app).get("/api/reports/top-products").set("Authorization",`Bearer ${token}`).expect(200);
  expect(Array.isArray(top.body)).toBe(true);
  await request(app).get("/api/reports/monthly-revenue").expect(401);
 });
 test("returns correct top-product and monthly-revenue aggregates",async()=>{
  const token=tokenFor(admin);
  const monthlyBefore=await request(app).get("/api/reports/monthly-revenue").set("Authorization",`Bearer ${token}`).expect(200);
  const quantity=2,unitPrice=Number(productA.price),amount=Math.round(quantity*unitPrice*100)/100;
  const order=await prisma.order.create({data:{customerId:customer.id,locationId:store.id,channel:"store",fulfillment:"in_store",status:"completed",subtotal:amount,discountAmount:0,totalAmount:amount,items:{create:{productId:productA.id,productName:productA.name,quantity,unitPrice,lineTotal:amount}}}});
  try {
   const top=await request(app).get("/api/reports/top-products?minUnits=2").set("Authorization",`Bearer ${token}`).expect(200);
   const row=top.body.find(item=>String(item.id)===String(productA.id));
   expect(row).toBeDefined();expect(row.units_sold).toBe(quantity);expect(Number(row.sales_amount)).toBeCloseTo(amount,2);
   const monthlyAfter=await request(app).get("/api/reports/monthly-revenue").set("Authorization",`Bearer ${token}`).expect(200);
   const month=order.createdAt.toISOString().slice(0,7),beforeRow=monthlyBefore.body.find(item=>String(item.month).startsWith(month)),afterRow=monthlyAfter.body.find(item=>String(item.month).startsWith(month));
   expect(afterRow.orders).toBe(Number(beforeRow?.orders||0)+1);expect(Number(afterRow.revenue)).toBeCloseTo(Number(beforeRow?.revenue||0)+amount,2);
  } finally {
   await prisma.order.delete({where:{id:order.id}});
  }
 });
});
