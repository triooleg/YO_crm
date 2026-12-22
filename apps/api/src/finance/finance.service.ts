import { allocatedInvoiceTotals, invoiceAllocation } from "./invoice-allocation";
import type { TaxesService } from "../taxes/taxes.service";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { InvoiceStatus, type Prisma, type User } from "@prisma/client";
import { PrismaService } from "../prisma.service";
import { appliedPaymentMinor } from "./exchange-rates";
import { CreateExpenseCategoryDto,CreateExpenseDto,UpdateExpenseCategoryDto,UpdateExpenseDto,CreateInvoiceDto,UpdateInvoiceDto,UpdateProductionSettingsDto,UpdateSettingDto } from "./finance.dto";
import { renderInvoicePdf } from "./invoice-pdf";
import { OrderDocumentsService } from "./order-documents.service";
import { invoiceDisplayNumber, presentInvoice } from "./invoice-number";
import { saveProductionSettingsTransaction } from "./production-settings";
function clientInvoiceScope(clientId: string): Prisma.InvoiceWhereInput {
  return {
    archivedAt: null,
    status: { not: InvoiceStatus.CANCELLED },
    order: { clientId, archivedAt: null, client: { archivedAt: null } },
  };
}

function invoiceOrderDisplayNumber(order: {
  number: string;
  sourceSystem: string | null;
  externalNumber: string | null;
  externalId: string | null;
}) {
  if (order.sourceSystem !== "YOLEOTARD_WEBSITE") return order.number;
  const canonical = order.number.trim();
  if (/^\d{2}-(?:\d{2}-)?\d+$/.test(canonical) || /^(?:YO|WEB)-[1-9]\d*$/i.test(canonical)) return canonical;
  return order.externalNumber?.trim() ||
    (order.externalId && /^[1-9]\d*$/.test(order.externalId) ? `WEB-${order.externalId}` : order.number);
}

@Injectable() export class FinanceService{
 constructor(private readonly prisma:PrismaService,private readonly taxes?:TaxesService,private readonly documents?:OrderDocumentsService){}
 private period(month?:string){const d=month&&/^\d{4}-\d{2}$/.test(month)?new Date(month+"-01T00:00:00Z"):new Date(),start=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)),end=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)),previousStart=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1,1));return{start,end,previousStart,month:start.toISOString().slice(0,7)}}
 async summary(month?:string){
  const r=this.period(month),trendStart=new Date(Date.UTC(r.start.getUTCFullYear(),r.start.getUTCMonth()-5,1));
  const [orders,payments,expenses,previousPayments,previousExpenses,categories,invoices,currencySetting,trendPayments,trendExpenses]=await Promise.all([
   this.prisma.order.findMany({where:{archivedAt:null},select:{id:true,number:true,priceMinor:true,depositRequiredMinor:true,currency:true,requiredDeliveryAt:true,client:{select:{displayName:true,country:true,language:true}},payments:{where:{voidedAt:null}},invoices:{where:{archivedAt:null},orderBy:{createdAt:"desc"}}}}),
   this.prisma.payment.findMany({where:{voidedAt:null,order:{archivedAt:null},receivedAt:{gte:r.start,lt:r.end}}}),
   this.prisma.expense.findMany({where:{archivedAt:null,incurredAt:{gte:r.start,lt:r.end},OR:[{orderId:null},{order:{archivedAt:null}}]},include:{category:true,order:{select:{id:true,number:true}}},orderBy:{incurredAt:"desc"}}),
   this.prisma.payment.findMany({where:{voidedAt:null,order:{archivedAt:null},receivedAt:{gte:r.previousStart,lt:r.start}}}),
   this.prisma.expense.findMany({where:{archivedAt:null,incurredAt:{gte:r.previousStart,lt:r.start},OR:[{orderId:null},{order:{archivedAt:null}}]}}),
   this.prisma.expenseCategory.findMany({where:{active:true},orderBy:[{sortOrder:"asc"},{name:"asc"}]}),
   this.prisma.invoice.findMany({where:{archivedAt:null,order:{archivedAt:null},issueDate:{gte:r.start,lt:r.end}},include:{order:{select:{id:true,number:true,priceMinor:true,currency:true,requiredDeliveryAt:true,client:{select:{displayName:true,country:true,language:true}}}}},orderBy:{issueDate:"desc"}}),
   this.prisma.appSetting.findUnique({where:{section_key:{section:"finance",key:"defaultCurrency"}}}),
   this.prisma.payment.findMany({where:{voidedAt:null,order:{archivedAt:null},receivedAt:{gte:trendStart,lt:r.end}}}),
   this.prisma.expense.findMany({where:{archivedAt:null,incurredAt:{gte:trendStart,lt:r.end},OR:[{orderId:null},{order:{archivedAt:null}}]}})
  ]);
  const currency=typeof currencySetting?.value==="string"?currencySetting.value:"EUR",sum=(xs:{amountMinor:number;currency:string}[])=>xs.filter(x=>x.currency===currency).reduce((total,x)=>total+x.amountMinor,0),sumPayments=(xs:{amountMinor:number;currency:string;appliedAmountMinor:number|null;appliedCurrency:string|null}[])=>xs.reduce((total,payment)=>total+appliedPaymentMinor(payment,currency),0),receivedMinor=sumPayments(payments),expensesMinor=sum(expenses),previousReceivedMinor=sumPayments(previousPayments),previousExpensesMinor=sum(previousExpenses);
  const categoryBreakdown=Array.from(new Map(expenses.map(expense=>[expense.categoryId,expense.category])).values()).map(category=>({id:category.id,name:category.name,amountMinor:sum(expenses.filter(expense=>expense.categoryId===category.id))})).filter(item=>item.amountMinor>0).sort((x,y)=>y.amountMinor-x.amountMinor);
  const monthlyTrend=Array.from({length:6},(_,index)=>{const date=new Date(Date.UTC(r.start.getUTCFullYear(),r.start.getUTCMonth()-5+index,1)),next=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1)),inside=(value:Date|string)=>{const point=new Date(value);return point>=date&&point<next};const receivedMinor=sumPayments(trendPayments.filter(item=>inside(item.receivedAt))),expensesMinor=sum(trendExpenses.filter(item=>inside(item.incurredAt)));return{month:date.toISOString().slice(0,7),receivedMinor,expensesMinor,profitMinor:receivedMinor-expensesMinor}});
  return{month:r.month,currency,orders:orders.map(order=>({...order,...(order.invoices?{invoices:order.invoices.map(presentInvoice)}:{})})),categories,expenses,invoices:invoices.map(presentInvoice),categoryBreakdown,monthlyTrend,current:{receivedMinor,expensesMinor,profitMinor:receivedMinor-expensesMinor},previous:{receivedMinor:previousReceivedMinor,expensesMinor:previousExpensesMinor,profitMinor:previousReceivedMinor-previousExpensesMinor}}
 }
 async createCategory(d:CreateExpenseCategoryDto,u:User){const name=d.name.trim();if(!name)throw new BadRequestException("Введите название статьи");return this.prisma.$transaction(async tx=>{const x=await tx.expenseCategory.create({data:{name}});await tx.auditLog.create({data:{actorId:u.id,action:"CREATE",entityType:"ExpenseCategory",entityId:x.id,after:x}});return x})}
 async createExpense(d:CreateExpenseDto,u:User){return this.prisma.$transaction(async tx=>{await this.validateExpenseRelations(tx,d.categoryId,d.orderId);const x=await tx.expense.create({data:{categoryId:d.categoryId,orderId:d.orderId,amountMinor:d.amountMinor,currency:d.currency.toUpperCase(),incurredAt:new Date(d.incurredAt),notes:d.notes?.trim()||null}});await tx.auditLog.create({data:{actorId:u.id,action:"CREATE",entityType:"Expense",entityId:x.id,after:x}});return x})}
 async updateCategory(id:string,d:UpdateExpenseCategoryDto,u:User){const name=d.name?.trim();if(d.name!==undefined&&!name)throw new BadRequestException("Введите название статьи");return this.prisma.$transaction(async tx=>{const before=await tx.expenseCategory.findUnique({where:{id}});if(!before)throw new NotFoundException("Статья расходов не найдена");const x=await tx.expenseCategory.update({where:{id},data:{name,active:d.active}});await tx.auditLog.create({data:{actorId:u.id,action:"UPDATE",entityType:"ExpenseCategory",entityId:id,before,after:x}});return x})}
 async updateExpense(id:string,d:UpdateExpenseDto,u:User){return this.prisma.$transaction(async tx=>{
  const before=await this.expenseForMutation(tx,id);
  if(this.taxes)await this.taxes.assertExpenseMutable(tx,id);
  if(before.orderShipment&&d.orderId!==undefined&&d.orderId!==before.orderShipment.orderId)throw new BadRequestException("Расход посылки нельзя перенести в другой заказ или отвязать от заказа");
  if(d.categoryId!==undefined)await this.validateExpenseCategory(tx,d.categoryId);
  if(d.orderId!==undefined&&d.orderId!==null)await this.validateExpenseOrder(tx,d.orderId);
  const x=await tx.expense.update({where:{id},data:{categoryId:d.categoryId,orderId:d.orderId,amountMinor:d.amountMinor,currency:d.currency?.toUpperCase(),incurredAt:d.incurredAt?new Date(d.incurredAt):undefined,notes:d.notes===null?null:d.notes?.trim()}});
  await this.syncExpenseShipment(tx,before,x.amountMinor,u.id,false);
  await tx.auditLog.create({data:{actorId:u.id,action:"UPDATE",entityType:"Expense",entityId:id,before,after:x}});return x;
 })}
 async archiveExpense(id:string,u:User){return this.prisma.$transaction(async tx=>{
  const before=await this.expenseForMutation(tx,id);
  if(this.taxes)await this.taxes.assertExpenseMutable(tx,id);
  const x=await tx.expense.update({where:{id},data:{archivedAt:new Date()}});
  await this.syncExpenseShipment(tx,before,0,u.id,true);
  await tx.auditLog.create({data:{actorId:u.id,action:"ARCHIVE",entityType:"Expense",entityId:id,before,after:x}});return x;
 })}
 private async expenseForMutation(tx:Prisma.TransactionClient,id:string){
  let before=await tx.expense.findFirst({where:{id,archivedAt:null},include:{orderShipment:true}});
  if(!before)throw new NotFoundException("Расход не найден");
  if(before.orderShipment){
   const orderId=before.orderShipment.orderId;
   await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))",orderId);
   before=await tx.expense.findFirst({where:{id,archivedAt:null},include:{orderShipment:true}});
   if(!before)throw new NotFoundException("Расход не найден");
   if(before.orderShipment&&before.orderShipment.orderId!==orderId)throw new BadRequestException("Связь расхода с посылкой изменилась. Обновите данные");
  }
  return before;
 }
 private async syncExpenseShipment(tx:Prisma.TransactionClient,before:Prisma.ExpenseGetPayload<{include:{orderShipment:true}}>,amountMinor:number,actorId:string,archive:boolean){
  const parcel=before.orderShipment;if(!parcel)return;
  const after=await tx.orderShipment.update({where:{id:parcel.id},data:{atelierCostMinor:amountMinor,...(archive?{atelierExpenseId:null}:{}),updatedAt:new Date(Math.max(Date.now(),parcel.updatedAt.getTime()+1))}});
  await tx.auditLog.create({data:{actorId,action:"UPDATE",entityType:"OrderShipment",entityId:parcel.id,before:parcel,after}});
 }

 settings(){return this.prisma.appSetting.findMany({where:{OR:[{section:"finance",key:{in:["invoicePrefix","sellerName","sellerAddress","defaultCurrency"]}},{section:"orders",key:"depositPercent"},{section:"production",key:{in:["defaultDurationDays","shippingLeadDays"]}}]},orderBy:[{section:"asc"},{key:"asc"}]})}
 async saveSetting(d:UpdateSettingDto,u:User){
  const allowed:Record<string,string[]>={finance:["invoicePrefix","sellerName","sellerAddress","defaultCurrency"],orders:["depositPercent"]};
  if(!allowed[d.section]?.includes(d.key))throw new BadRequestException("Настройка не разрешена");
  if(d.key==="defaultCurrency"&&!(["EUR","USD","UAH"] as unknown[]).includes(d.value))throw new BadRequestException("Недопустимая валюта");
  if(d.key==="depositPercent"&&(!Number.isInteger(d.value)||Number(d.value)<0||Number(d.value)>100))throw new BadRequestException("Предоплата должна быть от 0 до 100");
  if(["invoicePrefix","sellerName","sellerAddress"].includes(d.key)&&typeof d.value!=="string")throw new BadRequestException("Ожидается текстовое значение");
  return this.prisma.$transaction(async tx=>{
   const before=await tx.appSetting.findUnique({where:{section_key:{section:d.section,key:d.key}}});
   const x=await tx.appSetting.upsert({where:{section_key:{section:d.section,key:d.key}},create:{key:d.key,section:d.section,value:d.value as Prisma.InputJsonValue},update:{value:d.value as Prisma.InputJsonValue}});
   await tx.auditLog.create({data:{actorId:u.id,action:"UPDATE",entityType:"AppSetting",entityId:x.id,before:before as Prisma.InputJsonValue|undefined,after:x}});return x
  })
 }
 async saveProductionSettings(d:UpdateProductionSettingsDto,u:User){
  return this.prisma.$transaction(tx=>saveProductionSettingsTransaction(tx,d,u.id));
 }
 private async nextNumber(tx:Prisma.TransactionClient,date:Date){const y=String(date.getUTCFullYear()).slice(-2),invoicePrefix=await tx.appSetting.findUnique({where:{section_key:{section:"finance",key:"invoicePrefix"}}}),configured=typeof invoicePrefix?.value==="string"?invoicePrefix.value:"INV-YO",safePrefix=configured.toUpperCase().replace(/[^A-Z0-9-]/g,"").replace(/-+$/g,"")||"INV-YO",p=safePrefix+"-"+y+"-",lock=await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext('yoleotard-invoice-number'))"),last=await tx.invoice.findFirst({where:{number:{startsWith:p}},orderBy:{number:"desc"},select:{number:true}});return p+String(Number(last?.number.slice(-4)||0)+1).padStart(4,"0")}
 async createInvoice(d:CreateInvoiceDto,u:User){
  const o=await this.prisma.order.findFirst({where:{id:d.orderId,archivedAt:null}});if(!o)throw new NotFoundException("Заказ не найден");
  const issueDate=new Date(d.issueDate),dueDate=d.dueDate?new Date(d.dueDate):null;if(dueDate&&dueDate<issueDate)throw new BadRequestException("Срок оплаты не может быть раньше даты выпуска");
  const totalMinor=d.items.reduce((s,x)=>{const next=s+x.amountMinor*x.quantity;if(!Number.isSafeInteger(next))throw new BadRequestException("Сумма позиций инвойса превышает допустимое значение");return next},0);if(!totalMinor)throw new BadRequestException("Добавьте позиции инвойса");
  const document=d.templateKey&&this.documents?await this.documents.prepareInvoice(d):undefined;
  return this.prisma.$transaction(async tx=>{await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))",d.orderId);const activeOrder=await tx.order.findFirst({where:{id:d.orderId,archivedAt:null},select:{id:true,clientId:true,currency:true}});if(!activeOrder)throw new NotFoundException("Заказ не найден");const number=await this.nextNumber(tx,issueDate),x=await tx.invoice.create({data:{number,orderId:activeOrder.id,language:d.language,currency:activeOrder.currency,issueDate,dueDate,seller:d.seller as unknown as Prisma.InputJsonValue,customer:d.customer as unknown as Prisma.InputJsonValue,items:d.items as unknown as Prisma.InputJsonValue,notes:d.notes,totalMinor,templateKey:document?.templateKey,templateSnapshot:document?.templateSnapshot as unknown as Prisma.InputJsonValue|undefined,dataSnapshot:document?.dataSnapshot as unknown as Prisma.InputJsonValue|undefined,documentOptions:document?.documentOptions as unknown as Prisma.InputJsonValue|undefined}});await tx.activity.create({data:{clientId:activeOrder.clientId,orderId:activeOrder.id,type:"INVOICE_CREATED",summary:"Создан инвойс "+number,metadata:{invoiceId:x.id,templateKey:x.templateKey}}});await tx.auditLog.create({data:{actorId:u.id,action:"CREATE",entityType:"Invoice",entityId:x.id,after:x}});return x})
 }
async updateInvoice(id:string,d:UpdateInvoiceDto,u:User){return this.prisma.$transaction(async tx=>{const target=await tx.invoice.findFirst({where:{id,archivedAt:null},select:{orderId:true}});if(!target)throw new NotFoundException("Инвойс не найден");await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))",target.orderId);const before=await tx.invoice.findFirst({where:{id,archivedAt:null},include:{order:{select:{clientId:true,payments:{where:{voidedAt:null},select:{amountMinor:true,currency:true,appliedAmountMinor:true,appliedCurrency:true,externalStatus:true}},invoices:{where:{status:InvoiceStatus.PAID},select:{id:true,totalMinor:true,currency:true,dataSnapshot:true}}}}}});if(!before)throw new NotFoundException("Инвойс не найден");if(before.status===InvoiceStatus.PAID||before.status===InvoiceStatus.CANCELLED)throw new BadRequestException("Закрытый инвойс нельзя изменять");const contentChange=d.language!==undefined||d.dueDate!==undefined||d.seller!==undefined||d.customer!==undefined||d.items!==undefined||d.notes!==undefined;if(contentChange&&before.documentOptions&&typeof before.documentOptions==="object"&&"immutable" in before.documentOptions&&before.documentOptions.immutable===true)throw new BadRequestException("Сохранённый инвойс неизменяем; создайте копию");if(before.status===InvoiceStatus.ISSUED&&before.templateSnapshot&&before.dataSnapshot&&contentChange)throw new BadRequestException("Выпущенный инвойс неизменяем; разрешено только изменить его статус");const transitions:Record<string,InvoiceStatus[]>={[InvoiceStatus.DRAFT]:[InvoiceStatus.ISSUED,InvoiceStatus.CANCELLED],[InvoiceStatus.ISSUED]:[InvoiceStatus.PAID,InvoiceStatus.CANCELLED]};if(d.status&&d.status!==before.status&&!transitions[before.status]?.includes(d.status))throw new BadRequestException("Недопустимый переход статуса инвойса");const totalMinor=d.items?.reduce((sum,item)=>{const next=sum+item.amountMinor*item.quantity;if(!Number.isSafeInteger(next))throw new BadRequestException("Сумма позиций инвойса превышает допустимое значение");return next},0),effectiveTotal=totalMinor??before.totalMinor;if(d.status===InvoiceStatus.PAID){
 const allocation = invoiceAllocation({ ...before, totalMinor: effectiveTotal });
 const paid = before.order.payments.reduce((sum,payment) => sum + appliedPaymentMinor(payment, allocation.currency), 0);
 const allocated = allocatedInvoiceTotals(before.order.invoices.filter(invoice => invoice.id !== before.id));
 if (paid - (allocated.get(allocation.currency) ?? 0) < allocation.totalMinor)throw new BadRequestException("Инвойс нельзя отметить оплаченным до полной оплаты заказа")}const dueDate=d.dueDate===null?null:d.dueDate?new Date(d.dueDate):undefined;if(dueDate&&dueDate<before.issueDate)throw new BadRequestException("Срок оплаты не может быть раньше даты выпуска");const snapshots:{dataSnapshot?:unknown;templateSnapshot?:unknown}=before.status===InvoiceStatus.DRAFT&&before.templateSnapshot&&before.dataSnapshot&&this.documents?this.documents.updateInvoiceSnapshots(before,d):{};const x=await tx.invoice.update({where:{id},data:{status:d.status,language:d.language,dueDate,seller:d.seller as unknown as Prisma.InputJsonValue|undefined,customer:d.customer as unknown as Prisma.InputJsonValue|undefined,items:d.items as unknown as Prisma.InputJsonValue|undefined,notes:d.notes,totalMinor,dataSnapshot:snapshots.dataSnapshot as unknown as Prisma.InputJsonValue|undefined,templateSnapshot:snapshots.templateSnapshot as unknown as Prisma.InputJsonValue|undefined}});await tx.activity.create({data:{clientId:before.order.clientId,orderId:before.orderId,type:"INVOICE_UPDATED",summary:"Обновлён инвойс "+invoiceDisplayNumber(before),metadata:{invoiceId:x.id,status:x.status}}});await tx.auditLog.create({data:{actorId:u.id,action:"UPDATE",entityType:"Invoice",entityId:id,before:before as unknown as Prisma.InputJsonValue|undefined,after:x}});return presentInvoice(x)})}
 async clientInvoices(clientId: string) {
  const invoices = await this.prisma.invoice.findMany({
    where: clientInvoiceScope(clientId),
    take: 100,
    orderBy: [{ issueDate: "desc" }, { id: "desc" }],
    select: {
      id: true, orderId: true, number: true, issueDate: true, documentOptions: true,
      order: { select: { number: true, sourceSystem: true, externalNumber: true, externalId: true } },
    },
  });
  return invoices.map(invoice => ({
    id: invoice.id,
    number: invoiceDisplayNumber(invoice),
    orderId: invoice.orderId,
    orderNumber: invoiceOrderDisplayNumber(invoice.order),
    issueDate: invoice.issueDate,
  }));
 }
 async document(id:string, clientId?:string){const x=await this.prisma.invoice.findFirst({where:clientId===undefined?{id}:{id,...clientInvoiceScope(clientId)}});if(!x)throw new NotFoundException("Инвойс не найден");const options=x.documentOptions&&typeof x.documentOptions==="object"?x.documentOptions as Record<string,unknown>:{};if(options.immutable===true){const artifact=await this.prisma.appSetting.findUnique({where:{section_key:{section:"invoice-documents",key:x.id}}});const saved=artifact?.value as {pdfBase64?:string}|undefined;if(typeof saved?.pdfBase64!=="string"||!saved.pdfBase64)throw new BadRequestException("Сохранённый PDF недоступен");return{number:invoiceDisplayNumber(x),pdf:Buffer.from(saved.pdfBase64,"base64")}}if(x.archivedAt)throw new NotFoundException("Инвойс не найден");const pdf=x.templateSnapshot&&x.dataSnapshot&&this.documents?await this.documents.renderInvoiceSnapshot(x):await renderInvoicePdf(x);return{number:x.number,pdf}}
 private async validateExpenseRelations(tx:Prisma.TransactionClient,categoryId:string,orderId?:string|null){await this.validateExpenseCategory(tx,categoryId);if(orderId)await this.validateExpenseOrder(tx,orderId)}
 private async validateExpenseCategory(tx:Prisma.TransactionClient,categoryId:string){const category=await tx.expenseCategory.findFirst({where:{id:categoryId,active:true},select:{id:true}});if(!category)throw new BadRequestException("Выберите активную статью расходов")}
 private async validateExpenseOrder(tx:Prisma.TransactionClient,orderId:string){const order=await tx.order.findFirst({where:{id:orderId,archivedAt:null},select:{id:true}});if(!order)throw new BadRequestException("Выберите активный заказ")}
 private audit(u:User,action:string,type:string,id:string,after:unknown,before?:unknown){return this.prisma.auditLog.create({data:{actorId:u.id,action,entityType:type,entityId:id,before:before as Prisma.InputJsonValue|undefined,after:after as Prisma.InputJsonValue}})}
}
