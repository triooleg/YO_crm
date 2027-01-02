import {shippingEvidence,hasManagedEmptyItems,type ShippingEvidence} from './order-shipping-evidence';
import {BadRequestException} from '@nestjs/common';
import {ORDER_SOURCES,normalizeOrderSourceFilter,matchesOrderSource,type OrderSource} from './order-source';

type DateValue=Date|string;
export type OrderListReadQuery={minClientOrders?:string|number;clientId?:string;focusId?:string;source?:string;page?:string|number;pageSize?:string|number;quick?:string;status?:string;discipline?:string;sort?:string;direction?:string;overviewFilter?:string;period?:string};
type Row=ShippingEvidence&{compositionManaged?:boolean;compositionOperations?:{id:string}[];_count?:{items:number};id:string;number:string;orderSource?:OrderSource;createdAt:DateValue;requiredDeliveryAt?:DateValue|null;discipline?:string|null;notes?:string|null;country?:string|null;deliveryAddressSet?:boolean;deliveryAddressText?:string|null;deliveryAddressLine1?:string|null;deliveryAddressLine2?:string|null;deliveryCity?:string|null;deliveryRegion?:string|null;deliveryPostalCode?:string|null;deliveryTrackingCode?:string|null;client:{displayName:string;country?:string|null;city?:string|null;address?:string|null;postalCode?:string|null};items:{name?:string;quantity:number}[];payments:{amountMinor:number;currency:string;appliedAmountMinor?:number|null;appliedCurrency?:string|null;voidedAt?:DateValue|null}[];currency:string;priceMinor:number;depositRequiredMinor:number;salesStatus:string;salesStatusOptionId?:string|null;productionStatus:string;shippingStatus:string;productionSlot?:{startsAt:DateValue}|null;shipment?:{trackingNumber?:string|null;shippedAt?:DateValue|null;deliveredAt?:DateValue|null}|null};
const SALES_LABELS:Record<string,string>={NEW_LEAD:"Новый заказ",WAITING_CLIENT_REPLY:"Ожидается ответ",NEEDS_ESTIMATE:"Нужен расчёт",ESTIMATE_SENT:"Расчёт отправлен",DESIGN_DISCUSSION:"Обсуждение дизайна",WAITING_COACH_APPROVAL:"Согласование тренера",WAITING_DEPOSIT:"Ожидается предоплата",DEPOSIT_RECEIVED:"Предоплата получена",ORDER_CONFIRMED:"Заказ подтверждён",MEASUREMENTS_REQUIRED:"Нужны замеры",MEASUREMENTS_RECEIVED:"Замеры получены",READY_FOR_PRODUCTION:"Готов к производству",IN_PRODUCTION:"В производстве",FINAL_DECORATION:"Финальный декор",QUALITY_CONTROL:"Контроль качества",PHOTO_SENT:"Фото отправлено",WAITING_FINAL_PAYMENT:"Ожидается доплата",PAID:"Оплачено",READY_TO_SHIP:"Готов к отправке",SHIPPED:"Отправлено",DELIVERED:"Доставлено",REVIEW_REQUESTED:"Запрошен отзыв",COMPLETED:"Завершено",CANCELLED:"Отменено"};
const SHIPPING_LABELS:Record<string,string>={NOT_READY:'Не готов к отправке',READY:'Готов к отправке',LABEL_CREATED:'Накладная создана',SHIPPED:'Отправлен',IN_TRANSIT:'В пути',DELIVERED:'Доставлен',RETURNED:'Возвращён',LOST:'Утерян'};
const DISCIPLINES:Record<string,string>={RHYTHMIC_GYMNASTICS:'Художественная гимнастика',ACROBATIC_GYMNASTICS:'Акробатика',FIGURE_SKATING:'Фигурное катание',AEROBIC_GYMNASTICS:'Спортивная аэробика',BATON_TWIRLING_MAJORETTE:'Twirling',OTHER:'Другое'};
const QUICK=['all','active','urgent','deposit','depositShortfall','work','ready','completed','overdue'];
const SORT=['source','client','model','quantity','deadline','payment','production','delivery','status','created'];
const WORK=['SCHEDULED','MATERIALS','CUTTING','SEWING','DECORATION','QUALITY_CONTROL'];
const kyivDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
});
const orderCollator = new Intl.Collator('ru', {numeric: true, sensitivity: 'base'});
const day = (value: DateValue) => Date.parse(kyivDateFormat.format(new Date(value)));
function paid(row:Row):number|null {let total=0n;for(const p of row.payments){if(p.voidedAt)continue;const value=p.currency===row.currency?p.amountMinor:p.appliedCurrency===row.currency?p.appliedAmountMinor:null;if(value==null||!Number.isSafeInteger(value)||value<0)return null;total+=BigInt(value);}return total<=BigInt(Number.MAX_SAFE_INTEGER)?Number(total):null;}
const active=(row:Row)=>!['COMPLETED','CANCELLED'].includes(row.salesStatus);
export function normalizeOrderListRead(input:OrderListReadQuery){
 const source=normalizeOrderSourceFilter(input.source),page=Number(input.page??1),pageSize=Number(input.pageSize??20),quick=input.quick||'all',status=input.status||'all',discipline=input.discipline||'all',sort=input.sort||'created',direction=input.direction||'desc';
 if(!Number.isSafeInteger(page)||page<1||page>100000||![20,30,50,70,100].includes(pageSize)||!QUICK.includes(quick)||!SORT.includes(sort)||!['asc','desc'].includes(direction)||(status!=='all'&&status!=='active'&&!Object.hasOwn(SALES_LABELS,status)&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(status))||(discipline!=='all'&&!Object.hasOwn(DISCIPLINES,discipline)))throw new BadRequestException('Некорректные фильтры или страница заказов');
 const rawMin=input.minClientOrders;
 const minClientOrders=rawMin===undefined?undefined:(typeof rawMin==='string'||typeof rawMin==='number')&&/^\d+$/.test(String(rawMin))?Number(rawMin):NaN;
 if(minClientOrders!==undefined&&(!Number.isSafeInteger(minClientOrders)||minClientOrders<2||minClientOrders>100000))throw new BadRequestException('Некорректное минимальное количество заказов клиента');
 if(input.focusId&&(typeof input.focusId!=='string'||input.focusId.length>200))throw new BadRequestException('Некорректный заказ');
 return {focusId:input.focusId,source,page,pageSize,quick,status,discipline,sort,direction,...(minClientOrders===undefined?{}:{minClientOrders})};
}
export function buildOrderListPage<T extends Row>(records:T[],input:OrderListReadQuery,now=new Date(),statusLabels:ReadonlyMap<string,string>=new Map()) {
 const q = normalizeOrderListRead(input);
 const unique = new Map<string, T>();
 for (const row of records) unique.set(row.id, row);

 const metrics = {total: 0, active: 0, unpaid: 0, deposit: 0, urgent: 0, overdue: 0, ready: 0, completed: 0, work: 0};
 const sourceTotals = new Map<OrderSource, number>();
 const disciplines = new Set<string>();
 const rows: T[] = [];
 const sortValues = new Map<T, string | number | null>();
 let today: number | undefined;

 for (const row of unique.values()) {
  const source = row.orderSource ?? 'UNKNOWN';
  sourceTotals.set(source, (sourceTotals.get(source) ?? 0) + 1);
  if (row.discipline) disciplines.add(row.discipline);
  if (!matchesOrderSource(source, q.source)) continue;

  const isActive = active(row);
  const amount = isActive || q.sort === 'payment' ? paid(row) : null;
  const unpaid = isActive && amount === 0;
  const depositShortfall = isActive && amount !== null && amount < row.depositRequiredMinor;
  const completed = row.salesStatus === 'COMPLETED';
  const evidence = isActive && !hasManagedEmptyItems(row) &&
    !['LOST', 'RETURNED'].includes(row.shippingStatus) &&
    !['DELIVERED', 'REVIEW_REQUESTED'].includes(row.salesStatus) ? shippingEvidence(row) : null;
  const operational = evidence !== null && !evidence.complete;
  const deadline = operational && row.requiredDeliveryAt
    ? Math.round((day(row.requiredDeliveryAt) - (today ??= day(now))) / 86400000)
    : 9999;
  const urgent = deadline >= 0 && deadline <= 7;
  const overdue = deadline < 0;
  const work = operational && WORK.includes(row.productionStatus);
  const ready = evidence !== null && operational && !evidence.hasChildDispatch &&
    !['SHIPPED', 'DELIVERED'].includes(row.salesStatus) &&
    !['SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'RETURNED', 'LOST'].includes(row.shippingStatus) &&
    !row.shipment?.trackingNumber?.trim() && !row.deliveryTrackingCode?.trim() &&
    !row.shipment?.shippedAt && !row.shipment?.deliveredAt &&
    (row.salesStatus === 'READY_TO_SHIP' || row.shippingStatus === 'READY' || row.productionStatus === 'READY');

  metrics.total++;
  metrics.active += Number(isActive);
  metrics.unpaid += Number(unpaid);
  metrics.deposit += Number(depositShortfall);
  metrics.completed += Number(completed);
  metrics.urgent += Number(urgent);
  metrics.overdue += Number(overdue);
  metrics.work += Number(work);
  metrics.ready += Number(ready);

  const matchesQuick = { all: true, active: isActive, urgent, deposit: unpaid, depositShortfall, work, ready, completed, overdue };
  const matchesStatus = q.status === 'all' || (q.status === 'active' && isActive) ||
    q.status === row.salesStatusOptionId || q.status === row.salesStatus;
  if (!matchesQuick[q.quick as keyof typeof matchesQuick] || !matchesStatus ||
      (q.discipline !== 'all' && row.discipline !== q.discipline)) continue;

  rows.push(row);
  if (q.sort === 'payment') sortValues.set(row, amount === null ? null : Math.max(0, row.priceMinor - amount));
 }
 const sourceCounts = ORDER_SOURCES.map(source => ({source, count: sourceTotals.get(source) ?? 0}));
 const text=(value:DateValue|null|undefined)=>value?new Date(value).toISOString():'';
 const value=(row:T):string|number|null=>{
  if(q.sort==='client')return row.client.displayName;
  if(q.sort==='model')return `${row.items[0]?.name||row.notes||'Дизайн не указан'}|${DISCIPLINES[row.discipline||'']||'Не указан'}`;
  if(q.sort==='quantity')return row.items.reduce((n,item)=>n+(item.quantity??0),0);
  if(q.sort==='deadline')return row.requiredDeliveryAt?new Date(row.requiredDeliveryAt).getTime():null;
  if(q.sort==='source')return row.orderSource??'UNKNOWN';
  if(q.sort==='production')return `${text(row.productionSlot?.startsAt)}|${row.productionStatus}`;
  if(q.sort==='status')return statusLabels.get(row.salesStatusOptionId??row.salesStatus)??SALES_LABELS[row.salesStatus]??row.salesStatus;
  if(q.sort==='delivery'){const country=(row.deliveryAddressSet?row.country:row.country||row.client.country)||'',place=row.deliveryAddressSet?row.deliveryAddressText||[row.deliveryAddressLine1,row.deliveryAddressLine2,row.deliveryCity,row.deliveryRegion,row.deliveryPostalCode,row.country].filter(Boolean).join(', '):[row.client.address,row.client.city,row.client.postalCode,row.country||row.client.country].filter(Boolean).join(', ');return `${country.trim().replace(/^[A-Z]{2}\s+/i,'')||'Адрес не указан'}|${place||'Адрес не указан'}|${SHIPPING_LABELS[row.shippingStatus]||row.shippingStatus}`;}
  return new Date(row.createdAt).getTime();
 };
 const sortValue = (row: T) => {
  const cached = sortValues.get(row);
  if (cached !== undefined) return cached;
  const computed = value(row);
  sortValues.set(row, computed);
  return computed;
 };
 rows.sort((a,b)=>{const x=sortValue(a),y=sortValue(b),missing=(z:unknown)=>z===null||z===undefined||z==='';if(missing(x)!==missing(y))return missing(x)?1:-1;const compare=typeof x==='number'&&typeof y==='number'?x-y:orderCollator.compare(String(x??''),String(y??''));return compare*(q.direction==='asc'?1:-1)||orderCollator.compare(a.number,b.number)||orderCollator.compare(a.id,b.id);});
 const total=rows.length,focusIndex=q.focusId?rows.findIndex(row=>row.id===q.focusId):-1,page=focusIndex>=0?Math.floor(focusIndex/q.pageSize)+1:Math.min(q.page,Math.max(1,Math.ceil(total/q.pageSize)));
 return {focusFound:!q.focusId||focusIndex>=0,items:rows.slice((page-1)*q.pageSize,page*q.pageSize),total,page,pageSize:q.pageSize,metrics,sources:{total:unique.size,websiteCount:sourceTotals.get('WEBSITE')??0,breakdown:sourceCounts},disciplines:[...disciplines]};
}

/** Only fields needed for aggregate facets, eligibility and sorting. No files, measurement values or history. */
export const orderListCandidateSelect={
 compositionOperations:{take:1,select:{id:true}},_count:{select:{items:{where:{archivedAt:{not:null}}}}},
 id:true,number:true,createdAt:true,requiredDeliveryAt:true,discipline:true,notes:true,country:true,deliveryAddressSet:true,deliveryAddressText:true,deliveryAddressLine1:true,deliveryAddressLine2:true,deliveryCity:true,deliveryRegion:true,deliveryPostalCode:true,deliveryTrackingCode:true,
 currency:true,priceMinor:true,depositRequiredMinor:true,salesStatus:true,salesStatusOptionId:true,productionStatus:true,shippingStatus:true,
 client:{select:{displayName:true,country:true,city:true,address:true,postalCode:true}},
 items:{where:{archivedAt:null},orderBy:[{createdAt:'asc'},{id:'asc'}],select:{name:true,quantity:true,instances:{where:{archivedAt:null},select:{id:true,productionStatus:true}}}},
 payments:{where:{voidedAt:null},select:{amountMinor:true,currency:true,appliedAmountMinor:true,appliedCurrency:true}},
 orderShipments:{where:{archivedAt:null},select:{status:true,trackingNumber:true,shippedAt:true,deliveredAt:true,instances:{select:{id:true}}}},
 productionSlot:{select:{startsAt:true}},shipment:{select:{trackingNumber:true,shippedAt:true,deliveredAt:true}},
} satisfies import('@prisma/client').Prisma.OrderSelect;

export { clientHistoryOrderSelect, normalizeClientHistoryPage, normalizeOrderClientId, requireActiveOrderClient, summarizeClientOrderStatuses, presentClientHistoryOrder, presentClientHistoryCurrencyTotals } from './order-client-history';
