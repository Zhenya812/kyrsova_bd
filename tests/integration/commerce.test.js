import request from "supertest";
import app from "../../src/app.js";
import { prisma, disconnect } from "../../src/db.js";
import { createOrder, cancelOrder } from "../../src/services/orderService.js";
import jwt from "jsonwebtoken";

describe("API and transactional order integration",()=>{
 let customer,location,product,initialInventory;
 beforeAll(async()=>{
  customer=await prisma.customer.findUnique({where:{email:"customer@tails.test"}});
  location=await prisma.storeLocation.findFirst({where:{name:"Київ — Позняки",type:"store"}});
  product=await prisma.product.findUnique({where:{sku:"TAILS-020"}});
  if(!customer||!location||!product)throw new Error("Run npm run db:seed before integration tests.");
  initialInventory=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:location.id,productId:product.id}}});
 });
 afterAll(async()=>{
  if(initialInventory)await prisma.inventory.update({where:{locationId_productId:{locationId:location.id,productId:product.id}},data:{quantityOnHand:initialInventory.quantityOnHand,quantityReserved:initialInventory.quantityReserved}});
  await disconnect();
 });
 test("registers and authenticates a customer over HTTP",async()=>{
  const email=`integration-${Date.now()}@tails.test`;
  const registered=await request(app).post("/api/auth/register").send({firstName:"Тест",lastName:"Покупець",email,password:"TailsIntegration2026!"}).expect(201);
  expect(registered.body.customer.email).toBe(email);
  expect(registered.body.token).toBeTruthy();
  const login=await request(app).post("/api/auth/login").send({email,password:"TailsIntegration2026!"}).expect(200);
  expect(login.body.token).toBeTruthy();
  await prisma.customer.delete({where:{email}});
 });
 test("returns filtered catalog results over HTTP",async()=>{
  const response=await request(app).get(`/api/products?categoryId=${product.categoryId}&limit=5`).expect(200);
  expect(response.body.items.length).toBeGreaterThan(0);
  expect(response.body.items.every(item=>item.categoryId===String(product.categoryId))).toBe(true);
 });
 test("returns a buyer's order history with the purchased product name snapshot",async()=>{
  const order=await createOrder({customerId:String(customer.id),locationId:String(location.id),channel:"online",fulfillment:"pickup",paymentMethod:"online_card",items:[{productId:String(product.id),quantity:1}]});
  const originalName=product.name;
  try {
   await prisma.product.update({where:{id:product.id},data:{name:"Тимчасова назва після покупки"}});
   const token=jwt.sign({sub:String(customer.id),kind:"customer"},process.env.JWT_SECRET);
   const response=await request(app).get("/api/customers/me/orders?limit=10").set("Authorization",`Bearer ${token}`).expect(200);
   expect(response.body.items.some(row=>row.id===String(order.id)&&row.items[0].productName===originalName)).toBe(true);
   await request(app).post(`/api/orders/${order.id}/cancel`).set("Authorization",`Bearer ${token}`).expect(200);
  } finally {
   await prisma.product.update({where:{id:product.id},data:{name:originalName}});
   await prisma.order.delete({where:{id:order.id}});
  }
 });
 test("does not let a customer create a physical sale through the online order route or service",async()=>{
  const token=jwt.sign({sub:String(customer.id),kind:"customer"},process.env.JWT_SECRET);
  const before=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:location.id,productId:product.id}}});
  await request(app).post("/api/orders").set("Authorization",`Bearer ${token}`).send({channel:"store",fulfillment:"in_store",locationId:String(location.id),paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]}).expect(403);
  await expect(createOrder({customerId:String(customer.id),channel:"store",fulfillment:"in_store",locationId:String(location.id),paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]})).rejects.toMatchObject({status:403});
  const after=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:location.id,productId:product.id}}});expect(after.quantityOnHand).toBe(before.quantityOnHand);
 });
 test("reserves inventory atomically, rejects a concurrent last-unit order, and releases on cancellation",async()=>{
  await prisma.inventory.update({where:{locationId_productId:{locationId:location.id,productId:product.id}},data:{quantityOnHand:1,quantityReserved:0}});
  const input={customerId:String(customer.id),locationId:String(location.id),channel:"online",fulfillment:"pickup",paymentMethod:"cash",items:[{productId:String(product.id),quantity:1}]};
  const outcomes=await Promise.allSettled([createOrder(input),createOrder(input)]);
  expect(outcomes.filter(o=>o.status==="fulfilled")).toHaveLength(1);
  expect(outcomes.filter(o=>o.status==="rejected")).toHaveLength(1);
  const created=outcomes.find(o=>o.status==="fulfilled").value;
  let stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:location.id,productId:product.id}}});
  expect(stock.quantityReserved).toBe(1);
  await cancelOrder(String(created.id));
  expect(await prisma.payment.count({where:{orderId:created.id,status:"failed"}})).toBe(1);
  stock=await prisma.inventory.findUnique({where:{locationId_productId:{locationId:location.id,productId:product.id}}});
  expect(stock.quantityOnHand).toBe(1);
  expect(stock.quantityReserved).toBe(0);
  await prisma.order.delete({where:{id:created.id}});
 });
});
