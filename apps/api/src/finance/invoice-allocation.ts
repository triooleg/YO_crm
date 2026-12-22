type InvoiceAmount = { currency: string; totalMinor: number; dataSnapshot?: unknown };

export function invoiceAllocation(invoice: InvoiceAmount) {
  const snapshot = invoice.dataSnapshot as { immutableInvoice?: boolean; currencyConversion?: { from?: unknown; to?: unknown; originalTotalMinor?: unknown } } | null | undefined;
  const conversion = snapshot?.currencyConversion;
  const totalMinor = conversion?.originalTotalMinor;
  if (snapshot?.immutableInvoice === true && conversion?.to === invoice.currency &&
      typeof conversion.from === "string" && /^[A-Z]{3}$/.test(conversion.from) &&
      typeof totalMinor === "number" && Number.isSafeInteger(totalMinor) && totalMinor >= 0) {
    return { currency: conversion.from, totalMinor };
  }
  return { currency: invoice.currency, totalMinor: invoice.totalMinor };
}

export function allocatedInvoiceTotals(invoices: InvoiceAmount[]) {
  const totals = new Map<string, number>();
  for (const invoice of invoices) {
    const { currency, totalMinor } = invoiceAllocation(invoice);
    totals.set(currency, (totals.get(currency) ?? 0) + totalMinor);
  }
  return totals;
}
