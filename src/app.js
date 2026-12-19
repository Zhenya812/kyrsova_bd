import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "./db.js";
import { authenticate, allowRoles } from "./middleware/auth.js";
import { errorHandler, AppError } from "./utils/errors.js";
import { createOrder, cancelOrder } from "./services/orderService.js";
import { recordPayment, completeOrder, addReview, prepareOrder, dispatchOrder } from "./services/commerceService.js";
const app=express(); app.use(express.json()); app.use((req,res,next)=>{const send=res.json.bind(res);res.json=(body)=>send(JSON.parse(JSON.stringify(body,(_key,value)=>typeof value==="bigint"?value.toString():value)));next();});
const idSchema=z.union([z.string().regex(/^[1-9]\d*$/),z.number().int().positive().safe()]).transform(String);
const positiveInt=z.union([z.number().int().positive().safe(),z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().safe())]);
const nonNegativeInt=z.union([z.number().int().nonnegative().safe(),z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.number().int().nonnegative().safe())]);
const positiveAmount=z.union([z.number().finite(),z.string().regex(/^\d+(?:\.\d{1,2})?$/).transform(Number)]).pipe(z.number().positive());
const parseId=value=>idSchema.parse(value);
const orderBodySchema=z.object({locationId:idSchema,addressId:idSchema.optional(),channel:z.enum(["online","store"]).optional(),fulfillment:z.enum(["delivery","pickup","in_store"]).optional(),paymentMethod:z.enum(["online_card","cash","card_terminal"]),items:z.array(z.object({productId:idSchema,quantity:positiveInt})).min(1),promoCode:z.string().max(50).optional()});
app.get("/health",async(req,res)=>{await prisma.$queryRaw`SELECT 1`;res.json({status:"ok"});});
app.post("/api/auth/register",async(req,res)=>{
 const body=z.object({firstName:z.string().min(1).max(80),lastName:z.string().min(1).max(80),email:z.string().email(),password:z.string().min(10),phone:z.string().max(30).optional()}).parse(req.body);
 const passwordHash=await bcrypt.hash(body.password,12);
 const {password,...profile}=body;
 const customer=await prisma.customer.create({data:{...profile,passwordHash,email:body.email.toLowerCase()}});
 const token=jwt.sign({sub:String(customer.id),kind:"customer"},process.env.JWT_SECRET,{expiresIn:process.env.JWT_EXPIRES_IN||"8h"});
 res.status(201).json({customer:{id:String(customer.id),firstName:customer.firstName,lastName:customer.lastName,email:customer.email},token});
});
app.post("/api/auth/login",async(req,res)=>{
 const body=z.object({email:z.string().email(),password:z.string().min(1)}).parse(req.body);
 const [customer,employee]=await Promise.all([prisma.customer.findFirst({where:{email:body.email.toLowerCase(),deletedAt:null}}),prisma.employee.findFirst({where:{email:body.email.toLowerCase(),isActive:true}})]);
 const user=customer||employee;if(!user||!(await bcrypt.compare(body.password,user.passwordHash)))throw new AppError(401,"Невірний email або пароль.");
 const payload=customer?{sub:String(user.id),kind:"customer"}:{sub:String(user.id),kind:"employee",role:user.role,locationId:String(user.locationId)};
 res.json({token:jwt.sign(payload,process.env.JWT_SECRET,{expiresIn:process.env.JWT_EXPIRES_IN||"8h"})});
});
app.post("/api/customers/me/addresses",authenticate,async(req,res)=>{
 if(req.user.kind!=="customer")throw new AppError(403,"Операція доступна покупцеві.");
 const body=z.object({city:z.string().min(1).max(100),street:z.string().min(1).max(150),building:z.string().min(1).max(30),apartment:z.string().max(30).optional(),postalCode:z.string().min(1).max(20),isDefault:z.boolean().optional()}).parse(req.body);
 const address=await prisma.$transaction(async tx=>{if(body.isDefault)await tx.customerAddress.updateMany({where:{customerId:BigInt(req.user.sub),isDefault:true},data:{isDefault:false}});return tx.customerAddress.create({data:{...body,customerId:BigInt(req.user.sub)}});});
 res.status(201).json(address);
});app.delete("/api/customers/me",authenticate,async(req,res)=>{if(req.user.kind!=="customer")throw new AppError(403,"Операція доступна покупцеві.");await prisma.customer.update({where:{id:BigInt(req.user.sub)},data:{deletedAt:new Date()}});res.status(204).end();});
app.get("/api/products",async(req,res)=>{
 const query=z.object({limit:z.coerce.number().int().min(1).max(100).default(20),offset:nonNegativeInt.default(0),categoryId:idSchema.optional(),brandId:idSchema.optional(),animalTypeId:positiveInt.optional(),search:z.string().max(200).optional()}).parse(req.query);
 const {limit,offset}=query;
 const where={isActive:true};if(query.categoryId)where.categoryId=BigInt(query.categoryId);if(query.brandId)where.brandId=BigInt(query.brandId);if(query.animalTypeId)where.animals={some:{animalTypeId:query.animalTypeId}};if(query.search)where.name={contains:query.search,mode:"insensitive"};
 const [items,total]=await Promise.all([prisma.product.findMany({where,include:{brand:true,category:true},orderBy:{name:"asc"},skip:offset,take:limit}),prisma.product.count({where})]);res.json({items,total,limit,offset});
});
app.get("/api/products/:id",async(req,res)=>{const id=parseId(req.params.id);const p=await prisma.product.findUnique({where:{id:BigInt(id)},include:{brand:true,category:true,animals:{include:{animalType:true}},reviews:true}});if(!p||!p.isActive)throw new AppError(404,"Товар не знайдено.");res.json(p);});
app.post("/api/orders",authenticate,async(req,res)=>{if(req.user.kind!=="customer")throw new AppError(403,"Онлайн-замовлення може створити покупець.");const body=orderBodySchema.parse(req.body);if(body.channel!==undefined&&body.channel!=="online")throw new AppError(403,"Фізичний продаж має оформлювати працівник магазину.");const order=await createOrder({...body,channel:"online",customerId:req.user.sub});res.status(201).json(order);});
app.post("/api/orders/store",authenticate,allowRoles("admin","sales_assistant"),async(req,res)=>{const body=orderBodySchema.parse(req.body);if(body.addressId!==undefined)throw new AppError(400,"Для фізичного продажу адреса доставки не передається.");const order=await createOrder({...body,channel:"store",fulfillment:"in_store"},{employeeId:req.user.sub});res.status(201).json(order);});
app.post("/api/orders/:id/cancel",authenticate,async(req,res)=>{
 const order=await prisma.order.findUnique({where:{id:BigInt(parseId(req.params.id))}});
 if(!order)throw new AppError(404,"Замовлення не знайдено.");
 let actor={};
 if(req.user.kind==="customer"){
  if(String(order.customerId)!==req.user.sub||order.channel!=="online")throw new AppError(404,"Замовлення не знайдено.");
 }else if(req.user.kind==="employee"){
  const sameLocation=String(order.locationId)===String(req.user.locationId);
  const permitted=req.user.role==="admin"||(sameLocation&&req.user.role==="sales_assistant"&&order.fulfillment!=="delivery")||(sameLocation&&req.user.role==="warehouse_worker"&&order.fulfillment==="delivery");
  if(!permitted)throw new AppError(403,"Немає прав скасувати це замовлення.");
  actor={employeeId:req.user.sub};
 }else throw new AppError(403,"Скасування доступне покупцеві або працівнику.");
 res.json(await cancelOrder(req.params.id,actor));
});
app.get("/api/customers/me/orders",authenticate,async(req,res)=>{
 if(req.user.kind!=="customer")throw new AppError(403,"Історія замовлень доступна покупцеві.");
 const {limit,offset}=z.object({limit:z.coerce.number().int().min(1).max(100).default(20),offset:nonNegativeInt.default(0)}).parse(req.query);
 const where={customerId:BigInt(req.user.sub),channel:"online"};
 const [items,total]=await Promise.all([
  prisma.order.findMany({where,orderBy:[{createdAt:"desc"},{id:"desc"}],skip:offset,take:limit,include:{items:true,payments:{orderBy:{createdAt:"asc"}},location:true}}),
  prisma.order.count({where})
 ]);
 res.json({items,total,limit,offset});
});
app.post("/api/orders/:id/payments",authenticate,async(req,res)=>{const id=parseId(req.params.id);const body=z.object({method:z.enum(["online_card","cash","card_terminal"]),status:z.enum(["pending","paid","failed"]),amount:positiveAmount,providerReference:z.string().max(200).optional()}).parse(req.body);const order=await prisma.order.findUnique({where:{id:BigInt(id)}});if(!order)throw new AppError(404,"Замовлення не знайдено.");if(req.user.kind==="customer"&&String(order.customerId)!==req.user.sub)throw new AppError(404,"Замовлення не знайдено.");if(req.user.kind==="customer"&&!["pending","failed"].includes(body.status))throw new AppError(403,"Покупець може лише створити спробу оплати; результат має підтвердити платіжний сервіс.");if(req.user.kind==="employee"&&!( ["admin","sales_assistant"].includes(req.user.role)))throw new AppError(403,"Недостатньо прав.");if(req.user.kind==="employee"&&req.user.role!=="admin"&&String(req.user.locationId)!==String(order.locationId))throw new AppError(403,"Працівник може підтверджувати оплату лише для своєї локації.");const payment=await recordPayment(id,body);res.status(201).json(payment);});
app.post("/api/orders/:id/complete",authenticate,allowRoles("admin","sales_assistant","warehouse_worker"),async(req,res)=>res.json(await completeOrder(parseId(req.params.id),req.user.sub)));
app.post("/api/orders/:id/ready",authenticate,allowRoles("admin","sales_assistant"),async(req,res)=>res.json(await prepareOrder(parseId(req.params.id),req.user.sub)));
app.post("/api/orders/:id/dispatch",authenticate,allowRoles("admin","warehouse_worker"),async(req,res)=>res.json(await dispatchOrder(parseId(req.params.id),req.user.sub)));
app.post("/api/order-items/:id/reviews",authenticate,async(req,res)=>{if(req.user.kind!=="customer")throw new AppError(403,"Відгуки доступні покупцям.");const body=z.object({rating:positiveInt.pipe(z.number().max(5)),comment:z.string().max(2000).optional()}).parse(req.body);res.status(201).json(await addReview(req.user.sub,parseId(req.params.id),body.rating,body.comment));});
app.post("/api/inventory/receipt",authenticate,allowRoles("admin","warehouse_worker"),async(req,res)=>{
  const {locationId,productId,quantity,supplierId,note}=z.object({locationId:idSchema,productId:idSchema,quantity:positiveInt,supplierId:idSchema.optional(),note:z.string().max(500).optional()}).parse(req.body);const q=quantity;if(req.user.role!=="admin"&&String(req.user.locationId)!==locationId)throw new AppError(403,"Працівник може приймати товар лише у своїй локації.");
 const result=await prisma.$transaction(async tx=>{await tx.inventory.upsert({where:{locationId_productId:{locationId:BigInt(locationId),productId:BigInt(productId)}},create:{locationId:BigInt(locationId),productId:BigInt(productId),quantityOnHand:q,quantityReserved:0},update:{quantityOnHand:{increment:q}}});return tx.stockMovement.create({data:{locationId:BigInt(locationId),productId:BigInt(productId),employeeId:BigInt(req.user.sub),supplierId:supplierId?BigInt(supplierId):null,type:"receipt",quantity:q,note}});});res.status(201).json(result);
});
app.post("/api/inventory/transfer",authenticate,allowRoles("admin","warehouse_worker"),async(req,res)=>{
  const {fromLocationId,toLocationId,productId,quantity}=z.object({fromLocationId:idSchema,toLocationId:idSchema,productId:idSchema,quantity:positiveInt}).parse(req.body);const q=quantity;if(fromLocationId===toLocationId)throw new AppError(400,"Неприпустиме переміщення.");if(req.user.role!=="admin"&&String(req.user.locationId)!==fromLocationId)throw new AppError(403,"Працівник може переміщати товар лише зі своєї локації.")
 const result=await prisma.$transaction(async tx=>{const updated=await tx.$executeRaw`UPDATE inventory SET quantity_on_hand=quantity_on_hand-${q},updated_at=now() WHERE location_id=${BigInt(fromLocationId)} AND product_id=${BigInt(productId)} AND quantity_on_hand-quantity_reserved>=${q}`;if(!updated)throw new AppError(409,"Недостатній доступний залишок.");await tx.inventory.upsert({where:{locationId_productId:{locationId:BigInt(toLocationId),productId:BigInt(productId)}},create:{locationId:BigInt(toLocationId),productId:BigInt(productId),quantityOnHand:q,quantityReserved:0},update:{quantityOnHand:{increment:q}}});const ref=`TRANSFER-${Date.now()}`;await tx.stockMovement.createMany({data:[{locationId:BigInt(fromLocationId),relatedLocationId:BigInt(toLocationId),productId:BigInt(productId),employeeId:BigInt(req.user.sub),type:"transfer",quantity:-q,reference:ref},{locationId:BigInt(toLocationId),relatedLocationId:BigInt(fromLocationId),productId:BigInt(productId),employeeId:BigInt(req.user.sub),type:"transfer",quantity:q,reference:ref}]});return {reference:ref,quantity:q};});res.status(201).json(result);
});
app.get("/api/reports/top-products",authenticate,allowRoles("admin"),async(req,res)=>{
  const query=z.object({minUnits:positiveInt.default(1),from:z.string().datetime().optional(),to:z.string().datetime().optional()}).parse(req.query);if(query.from&&query.to&&new Date(query.from)>=new Date(query.to))throw new AppError(400,"Початок періоду має передувати його завершенню.");const minUnits=query.minUnits;
 const rows=await prisma.$queryRaw`WITH sales AS (SELECT p.id,p.name,p.category_id,SUM(oi.quantity)::int AS units_sold,SUM(oi.line_total)::numeric(12,2) AS sales_amount,ROW_NUMBER() OVER(PARTITION BY p.category_id ORDER BY SUM(oi.quantity) DESC,SUM(oi.line_total) DESC) AS category_rank FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id WHERE o.status='completed' AND o.created_at >= COALESCE(${query.from?new Date(query.from):new Date("2000-01-01")}::timestamptz,now()) AND o.created_at < COALESCE(${query.to?new Date(query.to):new Date("2100-01-01")}::timestamptz,now()) GROUP BY p.id,p.name,p.category_id HAVING SUM(oi.quantity) >= ${minUnits}) SELECT s.*,c.name AS category FROM sales s JOIN categories c ON c.id=s.category_id WHERE category_rank<=3 ORDER BY category,category_rank`;
 res.json(rows);
});
app.get("/api/reports/monthly-revenue",authenticate,allowRoles("admin"),async(req,res)=>res.json(await prisma.$queryRaw`SELECT date_trunc('month',o.created_at)::date AS month,COUNT(DISTINCT o.id)::int AS orders,SUM(o.total_amount)::numeric(12,2) AS revenue FROM orders o WHERE o.status='completed' GROUP BY 1 ORDER BY 1`));
app.use((req,res)=>res.status(404).json({error:"Маршрут не знайдено."}));app.use(errorHandler);
export default app;






