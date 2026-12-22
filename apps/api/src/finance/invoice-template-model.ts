import { BadRequestException } from "@nestjs/common";
import { websiteOrderCardFee } from "../orders/website-order-fee";
import { appliedPaymentMinor, convertMinorWithRate, type PaymentConversionSnapshot } from "./exchange-rates";
import { buildOrderDocumentSnapshot, type DocumentTemplateConfig } from "./order-document-model";

type Order = Parameters<typeof buildOrderDocumentSnapshot>[0];
export function invoiceTemplateSnapshot(order: Order, config: DocumentTemplateConfig, language: string) {
 const deliveryMinor = order.deliveryMinor ?? 0;
 const fieldKeys = [...config.fieldKeys];
 if (deliveryMinor && !fieldKeys.includes("finance.delivery")) {
   const totalIndex = fieldKeys.indexOf("finance.total");
   fieldKeys.splice(totalIndex < 0 ? fieldKeys.length : totalIndex, 0, "finance.delivery");
 }
 const snapshot=buildOrderDocumentSnapshot(order,[...fieldKeys,"client.name","delivery.recipient","client.address","table.items","finance.total","finance.paid","finance.balance"]);
 const customerName = String(snapshot.values["delivery.recipient"] || snapshot.values["client.name"] || "");
 snapshot.values["client.name"] = customerName;
 if (!fieldKeys.includes("delivery.recipient")) delete snapshot.values["delivery.recipient"];
 const addresses=String(snapshot.values["client.address"]??"");
 const required=[...new Set(["seller.name","customer.name","order.items.name",...config.requiredFields])];
 const present:Record<string,boolean>={"seller.name":!!config.seller.name.trim(),"seller.address":!!config.seller.address.trim(),"customer.name":!!customerName,"customer.address":!!addresses.trim(),"order.items.name":!!order.items?.length&&!order.items.some(item=>!item.name.trim())};
 const errors:Record<string,string>={"seller.name":"Заполните имя продавца в настройках шаблона","seller.address":"Заполните адрес продавца в настройках шаблона","customer.name":"Укажите получателя в адресе доставки или имя в карточке клиента","customer.address":"Заполните адрес клиента в карточке клиента","order.items.name":"Добавьте позиции с названиями в заказ"};
 const missing=required.filter(key=>!present[key]);
 if(missing.length)throw new BadRequestException({message:missing.map(key=>errors[key]).join(". "),fields:missing});
 if (!/^[A-Z]{3}$/.test(order.currency)) throw new BadRequestException("Некорректная валюта заказа");
 const financial=[order.priceMinor,order.deliveryMinor??0,order.giftWrapMinor??0,order.discountMinor??0,...(order.items??[]).flatMap(item=>[item.priceMinor,item.quantity])];
 if (financial.some(value=>!Number.isSafeInteger(value)) || order.priceMinor < 0 || order.priceMinor > 2147483647 || order.items?.some(item=>item.quantity<1||item.priceMinor<0)) throw new BadRequestException("Некорректная сумма или количество позиций заказа");
 const names:Record<string,string[]>={ru:["Подарочная упаковка","Скидка","Корректировка согласованной стоимости"],uk:["Подарункова упаковка","Знижка","Коригування погодженої вартості"],en:["Gift wrap","Discount","Agreed price adjustment"],fr:["Emballage cadeau","Remise","Ajustement du prix convenu"]};
 const labels=names[language]??names.en!;
 const add=(description:string,amountMinor:number)=>{if(amountMinor) snapshot.items.push({description,quantity:1,amountMinor,sku:"",designNumber:null,properties:[]})};
 add(config.labels.giftWrap??labels[0]!,order.giftWrapMinor??0);
 const websiteNet=order.sourceSystem==="YOLEOTARD_WEBSITE";
 if(!websiteNet)add(config.labels.discount??labels[1]!,-(order.discountMinor??0));
 const cardFee=websiteOrderCardFee({sourceSystem:order.sourceSystem??null,externalData:order.externalData,priceMinor:order.priceMinor});
 const feeNames:Record<string,string>={ru:"Комиссия за оплату картой",uk:"Комісія за оплату карткою",en:"Card payment fee",fr:"Frais de paiement par carte"};
 if(cardFee)add(config.labels.cardFee??feeNames[language]??feeNames.en!,cardFee);

 const lineTotal=snapshot.items.reduce((sum,item)=>sum+item.quantity*item.amountMinor,deliveryMinor);
 if(!Number.isSafeInteger(lineTotal))throw new BadRequestException("Сумма позиций превышает допустимое значение");
 add(config.labels.adjustment??labels[2]!,order.priceMinor-lineTotal);
 // Use the payment policy, including signed same-currency corrections. REFUNDED
 // status alone is not a refund ledger and never synthesizes a receipt.
 const paid=(order.payments??[]).reduce((sum,payment)=>sum+appliedPaymentMinor(payment,order.currency),0);
 if(!Number.isSafeInteger(paid))throw new BadRequestException("Некорректная сумма поступлений");
 snapshot.values["finance.total"]={minor:order.priceMinor,currency:order.currency};
 snapshot.values["finance.paid"]={minor:paid,currency:order.currency};
 snapshot.values["finance.balance"]={minor:order.priceMinor-paid,currency:order.currency};
 snapshot.payments=snapshot.payments.map((payment,index)=>({...payment,amountMinor:order.payments![index]!.amountMinor,appliedAmountMinor:order.payments![index]!.appliedAmountMinor??null}));
 return {...snapshot,fieldKeys,discountIncludedInItems:websiteNet,immutableInvoice:true};
}

export function convertInvoiceSnapshot(
  snapshot: ReturnType<typeof invoiceTemplateSnapshot>,
  conversion: PaymentConversionSnapshot & { originalTotalMinor: number },
  totalMinor: number,
  itemCount: number,
  language: string,
) {
  const { to, rate } = conversion;
  const convert = (minor: number) => Math.sign(minor) * convertMinorWithRate(Math.abs(minor), rate);
  const money = (minor: number) => ({ minor, currency: to });
  const originalBalanceMinor = (snapshot.values["finance.balance"] as { minor: number }).minor;
  const values = { ...snapshot.values };
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith("finance.") && value && typeof value === "object" && "minor" in value) {
      values[key] = money(convert(Number(value.minor)));
    }
  }
  const items = snapshot.items.map(item => ({ ...item, amountMinor: convert(item.amountMinor) }));
  const sumLines = (lines: typeof items) => lines.reduce((sum, item) => sum + item.quantity * item.amountMinor, 0);
  const shipping = values["finance.delivery"] as ReturnType<typeof money> | undefined;
  const rounding = totalMinor - (sumLines(items) + (shipping?.minor ?? 0));
  if (rounding) {
    const labels: Record<string, string> = { ru: "Округление при конвертации", uk: "Округлення під час конвертації", en: "Currency rounding", fr: "Arrondi de conversion" };
    items.push({ description: labels[language] ?? labels.en!, quantity: 1, amountMinor: rounding, sku: "", designNumber: null, properties: [] });
  }
  if ("finance.itemsTotal" in values) values["finance.itemsTotal"] = money(sumLines(items.slice(0, itemCount)));
  if ("finance.currency" in values) values["finance.currency"] = to;
  const paid = values["finance.paid"] as ReturnType<typeof money>;
  values["finance.total"] = money(totalMinor);
  values["finance.balance"] = money(totalMinor - paid.minor);
  return { ...snapshot, currency: to, values, items, currencyConversion: { ...conversion, originalBalanceMinor } };
}
