import { Injectable, NotFoundException } from '@nestjs/common';
import type { Discipline, Prisma, ProductionStatus } from '@prisma/client';
import { normalizeSalesCountry } from '../overview/sales-statistics-country';
import { PrismaService } from '../prisma.service';
import { orderDesignImageUrl } from './order-client-history';
import { isOrderFileName } from './order-file-policy';
import { hasManagedEmptyItems, parcelHasDispatchEvidence, shippingEvidence } from './order-shipping-evidence';
import { productionCalendarDate } from './production-context';

const designRoles = ['DESIGN_FRONT', 'DESIGN_BACK', 'DESIGN_GALLERY'] as const;
const activeOrders = {
  archivedAt: null,
  salesStatus: { notIn: ['CANCELLED', 'COMPLETED', 'REVIEW_REQUESTED'] },
  productionStatus: { notIn: ['CANCELLED'] },
} satisfies Prisma.OrderWhereInput;

const shipmentFacts = { trackingNumber: true, shippedAt: true, deliveredAt: true } as const;
const designSelect = { modelImagePath: true, externalImageUrl: true } as const;
const select = {
  ...designSelect,
  id: true, number: true, sourceSystem: true, externalNumber: true, externalId: true,
  salesStatus: true, productionStatus: true, shippingStatus: true, deliveryTrackingCode: true,
  discipline: true, country: true, deliveryAddressSet: true, requiredDeliveryAt: true,
  productionSlot: { select: { endsAt: true } },
  shipment: { select: shipmentFacts },
  orderShipments: {
    where: { archivedAt: null },
    select: { ...shipmentFacts, status: true, instances: { select: { id: true } } },
  },
  client: { select: { country: true } },
  compositionOperations: { take: 1, select: { id: true } },
  _count: { select: { items: { where: { archivedAt: { not: null } } } } },
  items: {
    where: { archivedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      ...designSelect, id: true, discipline: true, quantity: true, productionStatus: true,
      instances: { where: { archivedAt: null }, select: { id: true, productionStatus: true } },
    },
  },
  files: {
    where: { archivedAt: null, noteId: null, role: { in: [...designRoles] } },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    select: { id: true, orderItemId: true, path: true, mimeType: true },
  },
} satisfies Prisma.OrderSelect;

type PlanOrder = Prisma.OrderGetPayload<{ select: typeof select }>;
type PlanStatus = 'ready' | 'control' | 'work' | 'plan' | 'hold' | 'partial' | 'lost' | 'returned';
type DesignLocation = { kind: 'remote'; url: string } | { kind: 'local'; directory: 'order-models' | 'order-files'; name: string };
type Design = { kind: 'order' | 'item' | 'file'; id: string; location: DesignLocation };

const sports: Record<Discipline, string> = {
  RHYTHMIC_GYMNASTICS: 'Художественная гимнастика',
  ACROBATIC_GYMNASTICS: 'Спортивная акробатика',
  FIGURE_SKATING: 'Фигурное катание',
  AEROBIC_GYMNASTICS: 'Спортивная аэробика',
  BATON_TWIRLING_MAJORETTE: 'Твирлинг и мажоретки',
  OTHER: 'Другое',
};
const inWork = new Set<ProductionStatus>(['MATERIALS', 'CUTTING', 'SEWING', 'DECORATION']);
const websiteDesignHosts = new Set(['www.yoleotard.com', 'calendar.yoleotard.com', 'yoleotard.com']);
const imageMimeTypes: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function validatedOrderNumber(value: string | null) {
  const number = value?.trim();
  return number && /^(?:\d{2}-(?:\d{2,4}-)?|(?:YO|KC|KEYCRM|WEB)-(?:\d{2,4}-)?)\d{1,20}$/i.test(number)
    ? number
    : null;
}

function displayedNumber(order: PlanOrder) {
  const number = validatedOrderNumber(order.number);
  if (number) return number;
  if (order.sourceSystem === 'YOLEOTARD_WEBSITE') {
    const externalNumber = validatedOrderNumber(order.externalNumber);
    if (externalNumber) return externalNumber;
    if (order.externalId && /^[1-9]\d{0,19}$/.test(order.externalId)) return 'WEB-' + order.externalId;
  }
  return order.id;
}

function planShippingEvidence(order: PlanOrder) {
  const legacy = order.shipment;
  const legacyTracking = legacy?.trackingNumber?.trim();
  const orderTracking = order.deliveryTrackingCode?.trim();
  // Child tracking can be registered before carrier handoff. Explicit parcel
  // statuses and fact dates carry dispatch evidence for this plan.
  const parcels = order.orderShipments.map(parcel => ({ ...parcel, trackingNumber: null }));
  const legacyMirrorIndex = legacy ? order.orderShipments.findIndex(parcel => {
    const tracking = parcel.trackingNumber?.trim();
    if (legacyTracking || tracking) return Boolean(legacyTracking && legacyTracking === tracking);
    return Boolean(legacy.shippedAt || legacy.deliveredAt) &&
      parcel.shippedAt?.getTime() === legacy.shippedAt?.getTime() &&
      parcel.deliveredAt?.getTime() === legacy.deliveredAt?.getTime();
  }) : -1;
  // One unassigned, dispatched mirror preserves the legacy whole-order meaning.
  // Multiple parcels or assigned items require the normal coverage calculation.
  const [onlyParcel] = parcels;
  const wholeLegacyMirror = legacyMirrorIndex === 0 && parcels.length === 1 && onlyParcel &&
    onlyParcel.instances.length === 0 && parcelHasDispatchEvidence(onlyParcel);
  const rootTrackingMatchesParcel = Boolean(orderTracking &&
    order.orderShipments.some(parcel => parcel.trackingNumber?.trim() === orderTracking));
  const labelOnly = order.shippingStatus === 'LABEL_CREATED';
  const shipment = legacyMirrorIndex >= 0 && !wholeLegacyMirror ? null : legacy;
  return shippingEvidence({
    ...order,
    deliveryTrackingCode: labelOnly || rootTrackingMatchesParcel ? null : order.deliveryTrackingCode,
    shipment: labelOnly && shipment ? { ...shipment, trackingNumber: null } : shipment,
    orderShipments: parcels,
  });
}

function planStatus(order: PlanOrder): PlanStatus | null {
  if (hasManagedEmptyItems(order)) return null;
  const dispatch = planShippingEvidence(order);
  if (dispatch.exception === 'LOST') return 'lost';
  if (dispatch.exception === 'RETURNED') return 'returned';
  if (dispatch.delivered || dispatch.complete) return null;
  if (dispatch.partial) return 'partial';
  if (order.salesStatus === 'SHIPPED' || order.salesStatus === 'DELIVERED' || order.shippingStatus === 'DELIVERED') return null;

  const leaves = order.items.flatMap(item => item.instances.length
    ? item.instances.map(instance => instance.productionStatus)
    : [item.productionStatus]).filter(status => status !== 'CANCELLED');
  const ready = leaves.length ? leaves.every(status => status === 'READY') : order.productionStatus === 'READY';
  if (order.productionStatus === 'ON_HOLD') return 'hold';
  if (order.salesStatus === 'READY_TO_SHIP' || order.shippingStatus === 'READY' || ready) return 'ready';
  if (order.productionStatus === 'QUALITY_CONTROL' || order.salesStatus === 'QUALITY_CONTROL' || leaves.includes('QUALITY_CONTROL')) return 'control';
  if (inWork.has(order.productionStatus) || leaves.some(status => inWork.has(status) || status === 'READY') ||
    order.salesStatus === 'IN_PRODUCTION' || order.salesStatus === 'FINAL_DECORATION') return 'work';
  return 'plan';
}

function isPublicCatalogImage(value: string) {
  const url = new URL(value);
  return websiteDesignHosts.has(url.hostname) && !url.href.includes('?') &&
    url.pathname.startsWith('/wp-content/uploads/') && !/%(?:2f|5c|00)/i.test(url.pathname) &&
    /\.(?:jpe?g|png|webp|avif|gif)$/i.test(url.pathname);
}

function designLocations(order: PlanOrder): Design[] {
  const designs: Design[] = [];
  const models = order.items.length
    ? order.items.map(item => ({ kind: 'item' as const, id: item.id, source: item }))
    : [{ kind: 'order' as const, id: order.id, source: order }];
  for (const model of models) {
    const validatedUrl = orderDesignImageUrl(model.source, order.sourceSystem);
    if (!validatedUrl || (!model.source.modelImagePath && !isPublicCatalogImage(validatedUrl))) continue;
    const location: DesignLocation = model.source.modelImagePath
      ? { kind: 'local', directory: 'order-models', name: model.source.modelImagePath }
      : { kind: 'remote', url: validatedUrl };
    designs.push({ kind: model.kind, id: model.id, location });
  }
  const activeItemIds = new Set(order.items.map(item => item.id));
  for (const file of order.files) {
    const extension = file.path.split('.').at(-1) ?? '';
    if ((file.orderItemId && !activeItemIds.has(file.orderItemId)) || !isOrderFileName(file.path) ||
      !Object.hasOwn(imageMimeTypes, extension) || imageMimeTypes[extension] !== file.mimeType) continue;
    designs.push({
      kind: 'file', id: file.id,
      location: { kind: 'local', directory: 'order-files', name: file.path },
    });
  }
  return designs;
}

@Injectable()
export class ProductionPlanService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const records = await this.prisma.order.findMany({
      where: activeOrders, select, orderBy: [{ requiredDeliveryAt: 'asc' }, { id: 'asc' }],
    });
    const orders = records.flatMap(order => {
      const status = planStatus(order);
      if (!status) return [];
      const id = displayedNumber(order);
      const discipline = order.discipline ?? order.items.find(item => item.discipline)?.discipline;
      const country = order.deliveryAddressSet ? order.country : order.country || order.client.country;
      const images = designLocations(order).map(design => ({
        url: '/api/production-plan/' + encodeURIComponent(order.id) + '/images/' + design.kind + '/' + encodeURIComponent(design.id),
        alt: id,
      }));
      return [{
        id,
        name: discipline ? sports[discipline] : 'Заказ',
        sport: discipline ? sports[discipline] : 'Не указан',
        qty: order.items.length ? order.items.reduce((sum, item) => sum + item.quantity, 0) : 1,
        finish: order.productionSlot ? productionCalendarDate(order.productionSlot.endsAt) : null,
        ship: order.requiredDeliveryAt ? productionCalendarDate(order.requiredDeliveryAt) : null,
        country: normalizeSalesCountry(country).label,
        status,
        images,
      }];
    });
    return { orders };
  }

  async image(orderId: string, kind: string, designId: string): Promise<DesignLocation> {
    const order = await this.prisma.order.findFirst({ where: { ...activeOrders, id: orderId }, select });
    const design = order && planStatus(order) && designLocations(order).find(entry => entry.kind === kind && entry.id === designId);
    if (!design) throw new NotFoundException('Изображение не найдено');
    return design.location;
  }
}
