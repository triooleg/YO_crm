import { ConflictException } from '@nestjs/common';
import { kyivDate, monthlyAmount, wageFor } from './tax-math';
import { one, rows, type Config, type TaxEntry, type TaxPeriod, type TaxPolicy, type Tx } from './tax-store';

export type OpenMonthCorrection = {
  effectiveFrom: string;
  expectedPeriodRevision: number;
  unifiedWageRateBps: number;
  evidence: string;
};

export async function correctableOpenMonth(tx: Tx, config: Config, now = new Date()) {
  if (!config.enabled) throw new ConflictException('Налоговый учёт выключен');
  const month = kyivDate(now).slice(0, 7);
  const effectiveFrom = month + '-01';
  if (!['01', '04', '07', '10'].includes(month.slice(5))) {
    throw new ConflictException('Операция доступна в открытом первом месяце квартала');
  }
  const wage = wageFor(effectiveFrom);
  if (!wage || !wageFor(month.slice(0, 4) + '-01-01')) {
    throw new ConflictException('Отсутствует официальная база минимальной зарплаты');
  }
  const periods = await rows<TaxPeriod>(tx, 'SELECT * FROM "TaxPeriod" WHERE month >= $1 ORDER BY month LIMIT 2', month);
  const period = periods[0];
  if (periods.length !== 1 || period?.month !== month || period.state !== 'OPEN') {
    throw new ConflictException('Нужен открытый период без последующих созданных периодов');
  }
  const policy = period.snapshot.policy as TaxPolicy;
  if (policy.group !== 3 || policy.esvRateBps !== 2200 || await one(tx,
    `SELECT id FROM "TaxPolicy" WHERE state='PUBLISHED' AND "effectiveFrom" >= $1 LIMIT 1`, effectiveFrom)) {
    throw new ConflictException('Действующая политика или расписание не подходят для этой коррекции');
  }
  const payment = await one(tx, `SELECT id FROM "Payment" WHERE "voidedAt" IS NULL
    AND "receivedAt" >= (($1::date::timestamp AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'UTC')
    AND "receivedAt" < ((($1::date + interval '1 month') AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'UTC')
    LIMIT 1`, effectiveFrom);
  if (payment) throw new ConflictException('В периоде уже есть поступления, требующие сверки');

  const entries = await rows<TaxEntry>(tx, `SELECT e.* FROM "TaxEntry" e
    WHERE e."periodId"=$1 OR e."originalPeriodId"=$1
      OR e."rootId" IN (SELECT id FROM "TaxEntry" WHERE "periodId"=$1)
    ORDER BY e.sequence LIMIT 3`, period.id);
  if (entries.length) {
    const [root, final] = entries;
    const expected = monthlyAmount('ESV', month, policy).amountMinor;
    const validRoot = root?.kind === 'ROOT' && root.sourceKey === `month:${month}:ESV`
      && root.component === 'ESV' && root.periodId === period.id && root.policyId === policy.id
      && root.paymentId === null && root.orderId === null && root.amountMinor === null;
    const validFinal = !final || (final.kind === 'FINALIZE' && final.rootId === root?.id
      && final.component === 'ESV' && final.periodId === period.id && final.policyId === policy.id
      && expected !== null && final.amountMinor === expected && final.snapshot.basis?.wage?.version === wage.version);
    if (!validRoot || !validFinal || entries.length > 2) {
      throw new ConflictException('В периоде уже есть начисления или корректировки, требующие отдельной сверки');
    }
  }
  const settlement = await one(tx, `SELECT a.id FROM "TaxExpenseAllocation" a
    LEFT JOIN "TaxEntry" e ON e.id=a."rootId"
    WHERE e."periodId"=$1 OR to_char(a."incurredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv','YYYY-MM')=$2
    LIMIT 1`, period.id, month);
  if (settlement) throw new ConflictException('В периоде уже есть налоговые уплаты или распределения');
  return { period, policy, effectiveFrom };
}

export function periodPolicy(period: TaxPeriod, correction?: TaxPolicy | null): TaxPolicy {
  if (correction && correction.effectiveFrom === period.month + '-01' && correction.snapshot?.correctedPeriodId === period.id
    && correction.snapshot.priorPolicyId === period.policyId) return correction;
  return period.snapshot.policy as TaxPolicy;
}
