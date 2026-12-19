import "dotenv/config";
import bcrypt from "bcryptjs";
import { prisma, disconnect } from "../src/db.js";
try {
 const demoPassword=process.env.DEMO_PASSWORD;
 if(!demoPassword||demoPassword.length<12)throw new Error("Set DEMO_PASSWORD to at least 12 characters before seeding demo accounts.");
 const passwordHash=await bcrypt.hash(demoPassword,10);
 const locations=[];
 for(const x of [{name:"Київ — Поділ",city:"Київ",address:"вул. Сагайдачного, 12",type:"store"},{name:"Київ — Позняки",city:"Київ",address:"просп. Бажана, 8",type:"store"},{name:"Львів — Центр",city:"Львів",address:"пл. Ринок, 4",type:"store"},{name:"Центральний склад",city:"Київ",address:"вул. Промислова, 20",type:"warehouse"}]) locations.push(await prisma.storeLocation.upsert({where:{name_type:{name:x.name,type:x.type}},create:x,update:{city:x.city,address:x.address,isActive:true}}));
 for(const [i,role] of ["admin","sales_assistant","warehouse_worker"].entries()) await prisma.employee.upsert({where:{email:`${role}@tails.test`},create:{locationId:locations[role==="warehouse_worker"?3:0].id,firstName:"Демо",lastName:role,email:`${role}@tails.test`,passwordHash,role},update:{passwordHash,role,isActive:true}});
 for(const name of ["Собаки","Коти","Гризуни","Птахи","Риби"]) await prisma.animalType.upsert({where:{name},create:{name},update:{}});
 const catalog=["Корм","Ласощі","Іграшки","Догляд","Аксесуари"];
 const subNames=["Сухий корм","Функціональні ласощі","М'ячі та канати","Шампуні","Нашийники"];
 const cats=[];
 for(let i=0;i<catalog.length;i++){
  let parent=await prisma.category.findFirst({where:{parentId:null,name:catalog[i]}});
  if(!parent)parent=await prisma.category.create({data:{name:catalog[i]}});
  cats.push(await prisma.category.upsert({where:{parentId_name:{parentId:parent.id,name:subNames[i]}},create:{parentId:parent.id,name:subNames[i]},update:{}}));
 }
 const brands=[];for(const name of ["Tails Choice","Happy Paw","Aqua Life"])brands.push(await prisma.brand.upsert({where:{name},create:{name},update:{}}));
 const supplier=await prisma.supplier.upsert({where:{name:"PetFood Ukraine"},create:{name:"PetFood Ukraine",email:"supply@example.test",phone:"+380440000000"},update:{}});
 const animals=await prisma.animalType.findMany();
 const products=[];
 for(let i=1;i<=20;i++){
  const name=`Демо товар ${String(i).padStart(2,"0")}`,sku=`TAILS-${String(i).padStart(3,"0")}`;
  const p=await prisma.product.upsert({where:{sku},create:{sku,name,description:"Демонстраційний товар зоомагазину.",price:(100+i*17).toFixed(2),categoryId:cats[(i-1)%cats.length].id,brandId:brands[(i-1)%brands.length].id},update:{name,price:(100+i*17).toFixed(2),isActive:true}});
  products.push(p);const animal=animals[(i-1)%animals.length];await prisma.productAnimalType.upsert({where:{productId_animalTypeId:{productId:p.id,animalTypeId:animal.id}},create:{productId:p.id,animalTypeId:animal.id},update:{}});
  await prisma.productSupplier.upsert({where:{productId_supplierId:{productId:p.id,supplierId:supplier.id}},create:{productId:p.id,supplierId:supplier.id,supplierSku:`PF-${i}`},update:{}});
  for(let j=0;j<locations.length;j++)await prisma.inventory.upsert({where:{locationId_productId:{locationId:locations[j].id,productId:p.id}},create:{locationId:locations[j].id,productId:p.id,quantityOnHand:j===3?80:12,quantityReserved:0},update:{}});
 }
 const now=new Date();await prisma.promoCode.upsert({where:{code:"TAILS100"},create:{code:"TAILS100",discountAmount:100,minimumAmount:500,usageLimit:100,startsAt:new Date(now.getTime()-86400000),expiresAt:new Date(now.getTime()+365*86400000)},update:{discountAmount:100,minimumAmount:500,isActive:true}});
 await prisma.promoCode.upsert({where:{code:"WELCOME50"},create:{code:"WELCOME50",discountAmount:50,minimumAmount:200,startsAt:new Date(now.getTime()-86400000),expiresAt:new Date(now.getTime()+365*86400000)},update:{discountAmount:50,minimumAmount:200,isActive:true}});
 const customer=await prisma.customer.upsert({where:{email:"customer@tails.test"},create:{firstName:"Демо",lastName:"Покупець",email:"customer@tails.test",passwordHash},update:{passwordHash,deletedAt:null}});
 const address=await prisma.customerAddress.findFirst({where:{customerId:customer.id,isDefault:true}})||await prisma.customerAddress.create({data:{customerId:customer.id,city:"Київ",street:"Хрещатик",building:"1",postalCode:"01001",isDefault:true}});
 console.log(`Seed complete: ${locations.length} locations, ${products.length} products, ${animals.length} animal types, 1 supplier, demo accounts.`);
 if(!(await prisma.order.findFirst({where:{customerId:customer.id,channel:"store",items:{some:{productId:products[0].id}}}}))){
  const order=await prisma.order.create({data:{customerId:customer.id,locationId:locations[0].id,createdByEmployeeId:(await prisma.employee.findUnique({where:{email:"sales_assistant@tails.test"}})).id,channel:"store",fulfillment:"in_store",status:"completed",subtotal:products[0].price,totalAmount:products[0].price,items:{create:{productId:products[0].id,productName:products[0].name,quantity:1,unitPrice:products[0].price,lineTotal:products[0].price}}}});
  await prisma.payment.create({data:{orderId:order.id,method:"card_terminal",status:"paid",amount:order.totalAmount}});
  await prisma.inventory.update({where:{locationId_productId:{locationId:locations[0].id,productId:products[0].id}},data:{quantityOnHand:{decrement:1}}});
  await prisma.stockMovement.create({data:{locationId:locations[0].id,productId:products[0].id,type:"sale",quantity:1,reference:`ORDER-${order.id}`,note:"Демонстраційний продаж"}});
  await prisma.review.create({data:{customerId:customer.id,orderItemId:(await prisma.orderItem.findFirst({where:{orderId:order.id}})).id,productId:products[0].id,rating:5,comment:"Демонстраційний відгук."}});
 }
 if(!(await prisma.order.findFirst({where:{customerId:customer.id,channel:"online",fulfillment:"pickup",status:"pending"}}))){
  const order=await prisma.order.create({data:{customerId:customer.id,locationId:locations[1].id,channel:"online",fulfillment:"pickup",status:"pending",subtotal:products[1].price,totalAmount:products[1].price,items:{create:{productId:products[1].id,productName:products[1].name,quantity:1,unitPrice:products[1].price,lineTotal:products[1].price}}}});
  await prisma.$executeRaw`UPDATE inventory SET quantity_reserved=quantity_reserved+1 WHERE location_id=${locations[1].id} AND product_id=${products[1].id}`;
  await prisma.payment.create({data:{orderId:order.id,method:"online_card",status:"pending",amount:order.totalAmount}});
 }

 if(!(await prisma.order.findFirst({where:{customerId:customer.id,channel:"online",fulfillment:"delivery",status:"pending"}}))){
  const order=await prisma.order.create({data:{customerId:customer.id,locationId:locations[3].id,addressId:address.id,shippingCity:address.city,shippingStreet:address.street,shippingBuilding:address.building,shippingApartment:address.apartment,shippingPostalCode:address.postalCode,channel:"online",fulfillment:"delivery",status:"pending",subtotal:products[2].price,totalAmount:products[2].price,items:{create:{productId:products[2].id,productName:products[2].name,quantity:1,unitPrice:products[2].price,lineTotal:products[2].price}}}});
  await prisma.$executeRaw`UPDATE inventory SET quantity_reserved=quantity_reserved+1 WHERE location_id=${locations[3].id} AND product_id=${products[2].id}`;
  await prisma.payment.create({data:{orderId:order.id,method:"online_card",status:"failed",amount:order.totalAmount,providerReference:"DEMO-FAILED"}});
  await prisma.payment.create({data:{orderId:order.id,method:"online_card",status:"pending",amount:order.totalAmount,providerReference:"DEMO-RETRY"}});
 }} finally { await disconnect(); }




