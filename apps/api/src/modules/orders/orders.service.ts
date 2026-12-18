import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { OrderStatus } from '@prisma/client';
import {
  PERMISSIONS,
  type CreateOrderInput,
  type OrderListQuery,
  type OrderPreviewInput,
  type OrderTransitionInput,
  type UpdateOrderInput,
} from '@spiceos/contracts';
import { UnitOfWork, UowScope } from '../../shared/unit-of-work';
import { AggregateRoot } from '../../shared/domain/aggregate-root';
import { DomainEvent } from '../../shared/domain/domain-event';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../shared/domain/errors';
import type { Tx } from '../../shared/prisma/prisma.service';
import { RequestContextStore } from '../../shared/tenancy/request-context';
import { nextNumber } from '../../shared/sequences';
import { CatalogFacade } from '../catalog/catalog.facade';
import { CrmFacade } from '../crm/crm.facade';
import { planAssembly } from '../inventory/kit-assembly';
import { InventoryFacade } from '../inventory/inventory.facade';
import { InventoryService } from '../inventory/inventory.service';
import { PurchasingService, type ShortageLine, type ShortageResult } from '../purchasing/purchasing.service';
import { priceLines } from '../sales/quote-pricing';
import { addsVat } from '../invoicing/fiscal-settings.service';
import { CollectionsService } from '../receivables/collections.service';
import { orderTax, storedTax } from './order-tax';

/** Cajas que el sistema abrió para un pedido. */
type OpenedPacks = { variantId: string; sku: string; packs: number; units: number };

class OrderEvents extends AggregateRoot {
  emit(e: DomainEvent) {
    this.record(e);
  }
}

/** Transiciones válidas de un pedido. */
const TRANSITIONS: Record<string, string[]> = {
  PENDING_REVIEW: ['CONFIRMED', 'CANCELLED'],
  DRAFT: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PICKING', 'CANCELLED'],
  PICKING: ['READY', 'CANCELLED'],
  READY: ['DISPATCHED', 'CANCELLED'],
  DISPATCHED: ['DELIVERED'],
  DELIVERED: ['INVOICED'],
};

/** Pedidos en curso: desde que entran hasta que se entregan (los entregados salen del tablero). */
export const ACTIVE_STATUSES: OrderStatus[] = ['PENDING_REVIEW', 'DRAFT', 'CONFIRMED', 'PICKING', 'READY', 'DISPATCHED'];

/** Estados en los que el pedido todavía se puede editar. */
const EDITABLE: string[] = ['PENDING_REVIEW', 'DRAFT'];

const STATUS_LABEL: Record<string, string> = {
  PENDING_REVIEW: 'pendiente de revisión',
  DRAFT: 'borrador',
  CONFIRMED: 'confirmado',
  PICKING: 'en preparación',
  READY: 'listo para despachar',
  DISPATCHED: 'despachado',
  DELIVERED: 'entregado',
  INVOICED: 'facturado',
  CANCELLED: 'cancelado',
};

@Injectable()
export class OrdersService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly crm: CrmFacade,
    private readonly catalog: CatalogFacade,
    private readonly inventory: InventoryFacade,
    private readonly stock: InventoryService,
    private readonly purchasing: PurchasingService,
    private readonly collections: CollectionsService,
  ) {}

  /** Aviso cuando el cliente tiene deuda vencida: el pedido se puede tomar, pero no se entrega hasta regularizar. */
  private async overdueWarning(tx: Tx, customerId: string) {
    const debt = await this.collections.overdueDebt(tx, customerId);
    return debt
      ? `El cliente tiene deuda vencida de $${Math.round(debt.amount).toLocaleString('es-AR')} (hace ${debt.maxDaysOverdue} días): el pedido se toma, pero no se entrega hasta que regularice.`
      : null;
  }

  /** Precios, margen y disponible por línea, sin guardar nada. Lo usa la pantalla de armado. */
  preview(input: OrderPreviewInput) {
    const canSeeCost = RequestContextStore.get().permissions.has(PERMISSIONS.catalog.costRead);
    return this.uow.read(async (tx) => {
      const { priceListId } = await this.crm.assertCanOrder(tx, input.customerId);
      const priced = await this.catalog.price(tx, input.lines, priceListId);
      const available = await this.inventory.available(tx, input.warehouseId, input.lines.map((l) => l.variantId));
      const missing = input.lines.filter((l) => l.unitPrice === undefined && priced.get(l.variantId)?.listPrice == null);
      const pricing = priceLines(
        input.lines.filter((l) => !missing.includes(l)),
        priced,
        RequestContextStore.get().maxDiscount,
      );
      const byVariant = new Map(pricing.lines.map((l) => [l.variantId, l]));
      return {
        lines: input.lines.map((l) => {
          const v = priced.get(l.variantId)!;
          const p = byVariant.get(l.variantId);
          return {
            variantId: l.variantId,
            sku: v.sku,
            description: v.name,
            quantity: l.quantity,
            listPrice: v.listPrice,
            unitPrice: p?.unitPrice ?? null,
            discountPct: l.discountPct,
            lineTotal: p?.lineTotal ?? null,
            available: available.get(l.variantId) ?? 0,
            ...(canSeeCost && { marginPct: p?.marginPct ?? null }),
          };
        }),
        subtotal: pricing.subtotal,
        discountTotal: pricing.discountTotal,
        total: pricing.total,
        ...orderTax(pricing.total, input.withInvoice, await addsVat(tx)),
        ...(canSeeCost && { marginTotal: pricing.marginTotal }),
        warnings: [
          ...[await this.overdueWarning(tx, input.customerId)].filter((w): w is string => !!w),
          ...missing.map((l) => `${priced.get(l.variantId)!.name} no tiene precio en la lista del cliente; indicá un precio`),
          ...pricing.approvalReasons,
        ],
      };
    });
  }

  create(input: CreateOrderInput) {
    const ctx = RequestContextStore.get();
    this.assertBranch(input.branchId);
    return this.uow.run(async (tx, scope) => {
      const { priceListId } = await this.crm.assertCanOrder(tx, input.customerId);
      await this.assertWarehouse(tx, input.warehouseId, input.branchId);
      const pricing = priceLines(input.lines, await this.catalog.price(tx, input.lines, priceListId), 100);
      const id = randomUUID();
      const number = await nextNumber(tx, input.branchId, 'order', 'PED-');
      const tax = orderTax(pricing.total, input.withInvoice, await addsVat(tx));
      await tx.salesOrder.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          warehouseId: input.warehouseId,
          number,
          customerId: input.customerId,
          quoteId: input.quoteId,
          channel: input.channel,
          subtotal: pricing.subtotal,
          discountTotal: pricing.discountTotal,
          total: pricing.total,
          withInvoice: tax.withInvoice,
          taxTotal: tax.taxTotal,
          marginTotal: pricing.marginTotal,
          requestedDate: input.requestedDate ? new Date(input.requestedDate) : null,
          notes: input.notes,
          sellerId: ctx.onBehalfOf ?? ctx.userId,
          createdBy: ctx.onBehalfOf ?? ctx.userId,
          lines: { create: pricing.lines.map((l) => this.lineData(l)) },
          statusHistory: { create: { to: 'DRAFT', changedBy: ctx.actor } },
        },
      });
      const events = new OrderEvents();
      events.emit(new DomainEvent('order.created', 'order', id, { orderId: id, customerId: input.customerId, total: pricing.total }));
      scope.track(events);
      scope.auditLog({ action: 'order.create', entityType: 'order', entityId: id, after: { number, total: pricing.total } });
      return { id, number, total: pricing.total, ...tax };
    });
  }

  /**
   * Edita un borrador o un pedido web pendiente: reemplaza líneas y recalcula precios con la
   * lista vigente del cliente. En un pedido web también se puede cambiar el cliente (por ejemplo,
   * si ya existía con otro teléfono).
   */
  update(id: string, input: UpdateOrderInput) {
    return this.uow.run(async (tx, scope) => {
      const order = await this.findOrder(tx, id);
      if (!EDITABLE.includes(order.status)) throw new BusinessRuleError('Solo se pueden editar pedidos en borrador o pendientes de revisión');
      if (order.version !== input.version) throw new ConflictError('Otra persona modificó el pedido; recargalo y volvé a intentar');
      if (input.warehouseId) await this.assertWarehouse(tx, input.warehouseId, order.branchId);
      const customerId = input.customerId ?? order.customerId;
      const data: Record<string, unknown> = {
        ...(input.warehouseId && { warehouseId: input.warehouseId }),
        ...(input.notes !== undefined && { notes: input.notes }),
        ...(input.withInvoice !== undefined && { withInvoice: input.withInvoice }),
        ...(input.requestedDate !== undefined && { requestedDate: input.requestedDate ? new Date(input.requestedDate) : null }),
      };
      if (customerId !== order.customerId) {
        if (order.status !== 'PENDING_REVIEW') throw new BusinessRuleError('Solo se puede cambiar el cliente de un pedido web pendiente');
        await this.crm.assertCanOrder(tx, customerId);
        if (order.createdCustomer) await this.crm.discardWebProspect(tx, scope, order.customerId, id);
        Object.assign(data, { customerId, createdCustomer: false });
        // El teléfono con el que se hizo el pedido queda en la ficha del cliente elegido.
        await this.crm.attachPhone(tx, scope, customerId, order.contactPhone, order.contactName);
      }
      if (input.lines) {
        const { priceListId } = await this.crm.assertCanOrder(tx, customerId);
        const pricing = priceLines(input.lines, await this.catalog.price(tx, input.lines, priceListId), 100);
        await tx.salesOrderLine.deleteMany({ where: { orderId: id } });
        await tx.salesOrderLine.createMany({ data: pricing.lines.map((l) => ({ orderId: id, ...this.lineData(l) })) });
        Object.assign(data, {
          subtotal: pricing.subtotal,
          discountTotal: pricing.discountTotal,
          total: pricing.total,
          marginTotal: pricing.marginTotal,
        });
      }
      // El IVA se recalcula si cambian las líneas o si pasa a ser con o sin factura.
      const tax = orderTax(Number(data.total ?? order.total), input.withInvoice ?? order.withInvoice, await addsVat(tx));
      Object.assign(data, { withInvoice: tax.withInvoice, taxTotal: tax.taxTotal });
      await tx.salesOrder.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      scope.auditLog({ action: 'order.update', entityType: 'order', entityId: id, before: { total: Number(order.total) }, after: data });
      return { id, version: order.version + 1 };
    });
  }

  /**
   * Confirma (o aprueba un pedido web): valida cliente y reserva por FEFO lo que haya en stock
   * (guardando qué lote). Si faltan sueltos (también los de un combo), abre solo las cajas que
   * hagan falta. Lo que igual falta queda pendiente en la línea y se suma a la nota de pedido
   * del proveedor; se reserva al empezar la preparación.
   */
  confirm(id: string) {
    return this.uow.run(async (tx, scope) => {
      const order = await this.findOrder(tx, id);
      this.assertTransition(order.status, 'CONFIRMED');
      await this.crm.assertCanOrder(tx, order.customerId);
      const short: ShortageLine[] = [];
      const opened: OpenedPacks[] = [];
      const kits = await this.inventory.kitComponents(tx, order.lines.map((l) => l.variantId));
      // Primero cajas y granel, después sueltos y al final combos: así no se abre una caja que el
      // mismo pedido lleva cerrada.
      const rank = (l: (typeof order.lines)[number]) => (kits.has(l.variantId) ? 2 : l.variant.sku.endsWith('-U') ? 1 : 0);
      const lines = [...order.lines].sort((a, b) => rank(a) - rank(b));
      for (const line of lines) {
        // Un combo reserva primero los ya armados y, para el resto, cada componente; la reserva queda en la línea del combo.
        const comps = kits.get(line.variantId);
        let units = Number(line.quantity);
        if (comps) units = await this.reserveReadyKits(tx, order, line.id, line.variantId, units);
        const parts = comps?.map((c) => ({ variantId: c.variantId, sku: c.sku, perUnit: c.quantity })) ?? [{ variantId: line.variantId, sku: line.variant.sku, perUnit: 1 }];
        let backorder = 0;
        for (const part of units > 0 ? parts : []) {
          const missing = await this.reserveOpeningPacks(tx, scope, order, line.id, part, units * part.perUnit, opened);
          if (missing > 0) {
            short.push({ orderLineId: line.id, variantId: part.variantId, missing });
            backorder = Math.max(backorder, Math.ceil(missing / part.perUnit));
          }
        }
        if (backorder > 0) await tx.salesOrderLine.update({ where: { id: line.id }, data: { backorderQty: backorder } });
      }
      const shortages: ShortageResult[] = short.length
        ? await this.purchasing.addShortages(tx, scope, { branchId: order.branchId, warehouseId: order.warehouseId, orderNumber: order.number }, short)
        : [];
      await this.setStatus(tx, order, 'CONFIRMED', { confirmedAt: new Date() }, order.status === 'PENDING_REVIEW' ? 'Pedido web aprobado' : undefined);
      this.emit(scope, 'order.confirmed', order, { confirmedAt: new Date().toISOString(), backorder: short.length > 0 });
      scope.auditLog({ action: 'order.confirm', entityType: 'order', entityId: id, after: { shortages, openedPacks: opened } });
      await this.stock.checkBelowMinimum(tx, scope, [
        ...order.lines.filter((l) => !kits.has(l.variantId)).map((l) => l.variantId),
        ...[...kits.values()].flatMap((c) => c.map((x) => x.variantId)),
        ...opened.map((o) => o.variantId),
      ]);
      return { id, status: 'CONFIRMED', shortages, openedPacks: await this.describeOpened(tx, opened) };
    });
  }

  /**
   * Reserva `quantity` de una presentación para la línea. Si es un suelto y no alcanza, abre cajas
   * (la que más stock tenga) y reserva lo que salió. Si comparte stock con otra presentación, pasa de
   * esa. Devuelve lo que igual faltó.
   */
  private async reserveOpeningPacks(
    tx: Tx,
    scope: UowScope,
    order: { id: string; number: string; warehouseId: string },
    orderLineId: string,
    part: { variantId: string; sku: string },
    quantity: number,
    opened: OpenedPacks[],
  ) {
    const ctx = RequestContextStore.get();
    const first = await this.inventory.reserveUpTo(tx, order.warehouseId, part.variantId, quantity);
    let { allocations, missing } = first;
    if (missing > 0 && /-U$/i.test(part.sku)) {
      const packs = await this.stock.openPacksForOrder(tx, scope, { warehouseId: order.warehouseId, unitVariantId: part.variantId, units: missing, order });
      if (packs.length) {
        opened.push(...packs);
        const second = await this.inventory.reserveUpTo(tx, order.warehouseId, part.variantId, missing);
        allocations = [...allocations, ...second.allocations];
        missing = second.missing;
      }
    }
    if (missing > 0) {
      // Misma mercadería con otro nombre (ej. pimentón a granel): se pasa stock de la otra presentación.
      const moved = await this.stock.shareStockForOrder(tx, scope, { warehouseId: order.warehouseId, variantId: part.variantId, units: missing, order });
      if (moved.length) {
        const third = await this.inventory.reserveUpTo(tx, order.warehouseId, part.variantId, missing);
        allocations = [...allocations, ...third.allocations];
        missing = third.missing;
      }
    }
    if (allocations.length) {
      await tx.orderAllocation.createMany({
        data: allocations.map((a) => ({ tenantId: ctx.tenantId, orderLineId, stockItemId: a.stockItemId, lotId: a.lotId, quantity: a.quantity })),
      });
    }
    return missing;
  }

  /**
   * Qué cajas abriría el sistema para los sueltos (y los combos) que todavía no están reservados:
   * al confirmar, todo el pedido; ya confirmado, lo que quedó pendiente. También lo que faltaría
   * aun abriendo todas las cajas.
   */
  private async previewOpening(
    tx: Tx,
    o: { status: string; warehouseId: string; lines: { variantId: string; quantity: unknown; backorderQty: unknown; variant: { sku: string }; allocations: { quantity: unknown; stockItem: { variantId: string } }[] }[] },
  ) {
    const confirmed = o.status === 'CONFIRMED';
    const lines = confirmed ? o.lines.filter((l) => Number(l.backorderQty) > 0) : o.lines;
    if (!lines.length) return { packs: [], missing: [] };
    const kits = await this.inventory.kitComponents(tx, lines.map((l) => l.variantId));
    const kitReady = await this.inventory.stockAvailable(tx, o.warehouseId, [...kits.keys()]);
    const need = new Map<string, { sku: string; quantity: number }>();
    const add = (variantId: string, sku: string, q: number) => {
      if (q <= 0 || !/-U$/i.test(sku)) return;
      need.set(variantId, { sku, quantity: (need.get(variantId)?.quantity ?? 0) + q });
    };
    for (const l of lines) {
      const reserved = (id: string) => l.allocations.filter((a) => a.stockItem.variantId === id).reduce((s, a) => s + Number(a.quantity), 0);
      const comps = kits.get(l.variantId);
      if (!comps) {
        add(l.variantId, l.variant.sku, confirmed ? Number(l.backorderQty) : Number(l.quantity));
        continue;
      }
      let toBuild = Number(l.quantity) - reserved(l.variantId);
      const ready = Math.max(0, Math.min(toBuild, kitReady.get(l.variantId) ?? 0));
      kitReady.set(l.variantId, (kitReady.get(l.variantId) ?? 0) - ready);
      toBuild -= ready;
      for (const c of comps) add(c.variantId, c.sku, toBuild * c.quantity - (confirmed ? reserved(c.variantId) : 0));
    }
    if (!need.size) return { packs: [], missing: [] };
    const ids = [...need.keys()];
    const loose = await this.inventory.stockAvailable(tx, o.warehouseId, ids);
    const packs = await this.inventory.packSources(tx, o.warehouseId, ids);
    const shared = await this.inventory.sharedStockSources(tx, o.warehouseId, ids);
    const plan = planAssembly(
      1,
      ids.map((id) => ({ variantId: id, sku: need.get(id)!.sku, perKit: need.get(id)!.quantity, available: loose.get(id) ?? 0, packs: packs.get(id) ?? [], shared: shared.get(id) ?? [] })),
    );
    const byPack = new Map<string, number>();
    for (const p of plan) for (const x of p.open) byPack.set(x.variantId, (byPack.get(x.variantId) ?? 0) + x.packs);
    const missing = plan.filter((p) => p.missing > 0);
    const variants = await tx.productVariant.findMany({
      where: { id: { in: [...byPack.keys(), ...missing.map((m) => m.variantId)] } },
      select: { id: true, sku: true, name: true, product: { select: { name: true } } },
      orderBy: { sku: 'asc' },
    });
    const name = new Map(variants.map((v) => [v.id, `${v.product.name} ${v.name}`]));
    return {
      packs: variants.filter((v) => byPack.has(v.id)).map((v) => ({ sku: v.sku, description: name.get(v.id)!, packs: byPack.get(v.id)! })),
      missing: missing.map((m) => ({ sku: m.sku, description: name.get(m.variantId) ?? m.sku, missing: m.missing })),
    };
  }

  /** Reserva combos ya armados (stock propio del combo). Devuelve cuántos faltan armar con sobres. */
  private async reserveReadyKits(tx: Tx, order: { warehouseId: string }, orderLineId: string, kitVariantId: string, quantity: number) {
    const { allocations, missing } = await this.inventory.reserveUpTo(tx, order.warehouseId, kitVariantId, quantity);
    if (allocations.length) {
      const ctx = RequestContextStore.get();
      await tx.orderAllocation.createMany({
        data: allocations.map((a) => ({ tenantId: ctx.tenantId, orderLineId, stockItemId: a.stockItemId, lotId: a.lotId, quantity: a.quantity })),
      });
    }
    return missing;
  }

  /** Cajas abiertas, sumadas por presentación y con su nombre, para mostrar qué caja agarrar. */
  private async describeOpened(tx: Tx, opened: { variantId: string; packs: number }[]) {
    const byVariant = new Map<string, number>();
    for (const o of opened) byVariant.set(o.variantId, (byVariant.get(o.variantId) ?? 0) + o.packs);
    if (!byVariant.size) return [];
    const variants = await tx.productVariant.findMany({
      where: { id: { in: [...byVariant.keys()] } },
      select: { id: true, sku: true, name: true, product: { select: { name: true } } },
      orderBy: { sku: 'asc' },
    });
    return variants.map((v) => ({ sku: v.sku, description: `${v.product.name} ${v.name}`, packs: byVariant.get(v.id)! }));
  }

  /** Preparación, despacho (descuenta stock de los lotes reservados), entrega y cancelación. */
  transition(id: string, input: OrderTransitionInput) {
    return this.uow.run(async (tx, scope) => {
      const order = await this.findOrder(tx, id);
      this.assertTransition(order.status, input.to);
      // En un combo, cada reserva es de un componente: sale con su presentación y su costo.
      const allocations = order.lines.flatMap((l) =>
        l.allocations.map((a) => ({
          stockItemId: a.stockItemId,
          lotId: a.lotId,
          quantity: Number(a.quantity),
          variantId: a.stockItem.variantId,
          unitCost: a.stockItem.variantId === l.variantId ? Number(l.unitCost) : Number(a.stockItem.variant.currentCost),
        })),
      );
      if (input.to === 'CANCELLED') {
        if (!RequestContextStore.get().permissions.has(PERMISSIONS.orders.confirm)) throw new BusinessRuleError('No tenés permiso para cancelar pedidos');
        if (!input.reason?.trim()) throw new BusinessRuleError('Indicá el motivo de la cancelación');
        await this.inventory.release(tx, allocations);
        await tx.orderAllocation.deleteMany({ where: { orderLineId: { in: order.lines.map((l) => l.id) } } });
        // Un pedido web descartado (duplicado, mal hecho) no deja un cliente fantasma.
        if (order.status === 'PENDING_REVIEW' && order.createdCustomer) await this.crm.discardWebProspect(tx, scope, order.customerId, id);
        this.emit(scope, 'order.cancelled', order, { reason: input.reason });
      }
      if (input.to === 'PICKING') await this.reserveBackorders(tx, scope, order);
      if (input.to === 'DISPATCHED') {
        await this.inventory.consume(tx, allocations, { type: 'sales_order', id });
        this.emit(scope, 'order.dispatched', order, {});
      }
      if (input.to === 'DELIVERED') {
        for (const l of order.lines) await tx.salesOrderLine.update({ where: { id: l.id }, data: { deliveredQty: l.quantity } });
        this.emit(scope, 'order.delivered', order, {});
        // Entregado: pasa a la cuenta del cliente (si ya pagó, se cubre con ese cobro).
        await this.collections.chargeDeliveredOrder(tx, scope, id);
      }
      await this.setStatus(tx, order, input.to, {}, input.reason);
      // Si ya se facturó antes de entregarlo, al entregarlo queda directamente facturado.
      if (input.to === 'DELIVERED' && (await tx.invoice.count({ where: { orderId: id, status: { not: 'CANCELLED' }, NOT: { type: { startsWith: 'NC' } } } }))) {
        await this.setStatus(tx, { id, status: 'DELIVERED' }, 'INVOICED', {}, 'Ya estaba facturado');
      }
      scope.auditLog({ action: `order.${input.to.toLowerCase()}`, entityType: 'order', entityId: id, before: { status: order.status }, after: { status: input.to, reason: input.reason } });
      return { id, status: input.to };
    });
  }

  list(query: OrderListQuery) {
    const like = query.q?.trim();
    return this.uow.read(async (tx) => {
      const rows = await tx.salesOrder.findMany({
        where: {
          ...(query.status && { status: query.status }),
          ...(query.customerId && { customerId: query.customerId }),
          ...(like && {
            OR: [
              { number: { contains: like, mode: 'insensitive' } },
              { customer: { legalName: { contains: like, mode: 'insensitive' } } },
              { customer: { tradeName: { contains: like, mode: 'insensitive' } } },
            ],
          }),
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: { customer: { select: { legalName: true, tradeName: true } }, _count: { select: { lines: true } } },
      });
      return rows.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        customerId: o.customerId,
        customer: o.customer.tradeName ?? o.customer.legalName,
        channel: o.channel,
        total: Number(o.total),
        ...storedTax(o),
        lines: o._count.lines,
        requestedDate: o.requestedDate,
        createdAt: o.createdAt,
      }));
    });
  }

  /**
   * Tablero de inicio: todos los pedidos en curso (web, WhatsApp, teléfono) con cuándo entraron
   * al estado actual y si esperan mercadería. Al entregarse o cancelarse dejan de aparecer.
   */
  board() {
    return this.uow.read(async (tx) => {
      const rows = await tx.salesOrder.findMany({
        where: { status: { in: ACTIVE_STATUSES } },
        orderBy: { createdAt: 'asc' },
        take: 300,
        include: {
          customer: { select: { legalName: true, tradeName: true } },
          statusHistory: { orderBy: { changedAt: 'desc' }, take: 1, select: { changedAt: true } },
          lines: { where: { backorderQty: { gt: 0 } }, select: { id: true }, take: 1 },
        },
      });
      const overdue = await this.collections.overdueByCustomer(tx, rows.map((o) => o.customerId));
      return rows.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        customerId: o.customerId,
        customer: o.customer.tradeName ?? o.customer.legalName,
        channel: o.channel,
        total: Number(o.total),
        ...storedTax(o),
        requestedDate: o.requestedDate,
        createdAt: o.createdAt,
        statusSince: o.statusHistory[0]?.changedAt ?? o.createdAt,
        overdueDebt: overdue.get(o.customerId)?.amount ?? 0,
        waitingStock: o.lines.length > 0,
      }));
    });
  }

  get(id: string) {
    const canSeeCost = RequestContextStore.get().permissions.has(PERMISSIONS.catalog.costRead);
    return this.uow.read(async (tx) => {
      const o = await tx.salesOrder.findFirst({
        where: { id },
        include: {
          customer: { select: { id: true, legalName: true, tradeName: true, taxId: true, phone: true } },
          warehouse: { select: { id: true, name: true } },
          statusHistory: { orderBy: { changedAt: 'asc' } },
          lines: {
            orderBy: { variant: { sku: 'asc' } },
            include: {
              allocations: { include: { lot: { select: { code: true, expiresAt: true } }, stockItem: { select: { variantId: true, variant: { select: { sku: true } } } } } },
              variant: { select: { sku: true, name: true, product: { select: { name: true } }, kitComponents: { select: { quantity: true, component: { select: { sku: true, name: true, product: { select: { name: true } } } } } } } },
              purchaseOrderLine: { select: { purchaseOrder: { select: { id: true, number: true, status: true } } } },
            },
          },
        },
      });
      if (!o) throw new NotFoundError('Pedido', id);
      // Combos reservados de los ya armados en Inventario (salen en su bolsa, no se arman con sobres).
      const readyKits = (l: (typeof o.lines)[number]) =>
        l.allocations.filter((a) => a.stockItem.variant.sku === l.variant.sku).reduce((s, a) => s + Number(a.quantity), 0);
      const available = EDITABLE.includes(o.status) ? await this.inventory.available(tx, o.warehouseId, o.lines.map((l) => l.variantId)) : null;
      // Para detectar pedidos web repetidos: otros pedidos del mismo cliente en los últimos días.
      const duplicates =
        o.status === 'PENDING_REVIEW'
          ? await tx.salesOrder.findMany({
              where: { customerId: o.customerId, id: { not: o.id }, status: { not: 'CANCELLED' }, createdAt: { gte: new Date(o.createdAt.getTime() - 7 * 86_400_000) } },
              orderBy: { createdAt: 'desc' },
              take: 5,
              select: { id: true, number: true, status: true, total: true, createdAt: true },
            })
          : [];
      // Cajas que se van a abrir al confirmar o al preparar (para avisar antes de tocar el botón).
      const opening = ['DRAFT', 'PENDING_REVIEW', 'CONFIRMED'].includes(o.status) ? await this.previewOpening(tx, o) : { packs: [], missing: [] };
      // Cajas que el sistema abrió para este pedido (para saber qué caja agarrar).
      const openMoves = await tx.stockMovement.findMany({ where: { referenceType: 'sales_order', referenceId: o.id, type: 'PRODUCTION_OUT' }, select: { variantId: true, quantity: true } });
      const openedPacks = await this.describeOpened(tx, openMoves.map((m) => ({ variantId: m.variantId, packs: -Number(m.quantity) })));
      return {
        id: o.id,
        number: o.number,
        status: o.status,
        openedPacks,
        packsToOpen: opening.packs,
        missingAfterOpening: opening.missing,
        statusLabel: STATUS_LABEL[o.status],
        nextStatuses: TRANSITIONS[o.status] ?? [],
        version: o.version,
        channel: o.channel,
        branchId: o.branchId,
        customer: o.customer,
        warehouse: o.warehouse,
        requestedDate: o.requestedDate,
        notes: o.notes,
        contactName: o.contactName,
        contactPhone: o.contactPhone,
        webTotal: o.webTotal === null ? null : Number(o.webTotal),
        createdCustomer: o.createdCustomer,
        possibleDuplicates: duplicates.map((d) => ({ ...d, total: Number(d.total) })),
        // Cobranza: deuda vencida del cliente (frena la entrega) y cobro de este pedido.
        overdueDebt: o.status === 'CANCELLED' ? null : await this.collections.overdueDebt(tx, o.customerId),
        collection: await this.collections.orderCollection(tx, o.id),
        subtotal: Number(o.subtotal),
        discountTotal: Number(o.discountTotal),
        total: Number(o.total),
        ...storedTax(o),
        ...(canSeeCost && { marginTotal: Number(o.marginTotal) }),
        createdAt: o.createdAt,
        confirmedAt: o.confirmedAt,
        lines: o.lines.map((l) => ({
          id: l.id,
          variantId: l.variantId,
          sku: l.variant.sku,
          description: `${l.variant.product.name} ${l.variant.name}`,
          quantity: Number(l.quantity),
          deliveredQty: Number(l.deliveredQty),
          unitPrice: Number(l.unitPrice),
          discountPct: Number(l.discountPct),
          lineTotal: Number(l.lineTotal),
          ...(canSeeCost && { unitCost: Number(l.unitCost) }),
          ...(available && { available: available.get(l.variantId) ?? 0 }),
          backorderQty: Number(l.backorderQty),
          purchaseOrder: l.purchaseOrderLine?.purchaseOrder ?? null,
          lots: l.allocations.map((a) => ({ sku: a.stockItem.variant.sku, lot: a.lot?.code ?? null, expiresAt: a.lot?.expiresAt ?? null, quantity: Number(a.quantity) })),
          // Combo: cuántos salen ya armados y qué sobres lleva el resto (para armarlo al preparar el pedido).
          ...(l.variant.kitComponents.length > 0 && { readyKits: readyKits(l) }),
          components: l.variant.kitComponents.map((c) => ({
            sku: c.component.sku,
            description: `${c.component.product.name} ${c.component.name}`,
            quantity: Number(c.quantity) * (Number(l.quantity) - readyKits(l)),
          })),
        })),
        history: o.statusHistory.map((h) => ({ from: h.from, to: h.to, at: h.changedAt, by: h.changedBy, reason: h.reason })),
      };
    });
  }

  /**
   * Reserva lo que faltó al confirmar (abriendo cajas si son sueltos); si todavía no entró la
   * mercadería, no se puede preparar.
   */
  private async reserveBackorders(tx: Tx, scope: UowScope, order: Awaited<ReturnType<OrdersService['findOrder']>>) {
    const pending = order.lines.filter((l) => Number(l.backorderQty) > 0);
    const kits = await this.inventory.kitComponents(tx, pending.map((l) => l.variantId));
    const opened: OpenedPacks[] = [];
    for (const line of pending) {
      const label = `${line.variant.product.name} ${line.variant.name} (${line.variant.sku})`;
      // Combo: primero combos ya armados; a cada componente le falta lo que piden los combos que no
      // estaban armados menos lo que ya se reservó de él.
      const reserved = (variantId: string) => line.allocations.filter((a) => a.stockItem.variantId === variantId).reduce((s, a) => s + Number(a.quantity), 0);
      const comps = kits.get(line.variantId);
      let toBuild = Number(line.quantity) - reserved(line.variantId);
      if (comps) {
        const fromKits = comps.map((c) => Math.floor((toBuild * c.quantity - reserved(c.variantId)) / c.quantity + 1e-9));
        // Solo se toman combos armados para los que todavía no tienen ningún sobre reservado.
        const free = Math.max(0, Math.min(...fromKits));
        if (free > 0) toBuild -= free - (await this.reserveReadyKits(tx, order, line.id, line.variantId, free));
      }
      const parts = comps?.map((c) => ({ variantId: c.variantId, sku: c.sku, quantity: toBuild * c.quantity - reserved(c.variantId), label: `${c.sku} del ${label}` })) ?? [
        { variantId: line.variantId, sku: line.variant.sku, quantity: Number(line.backorderQty), label },
      ];
      for (const part of parts.filter((p) => p.quantity > 0)) {
        const missing = await this.reserveOpeningPacks(tx, scope, order, line.id, part, part.quantity, opened);
        if (missing > 0) throw new BusinessRuleError(`Todavía falta mercadería para preparar el pedido, aun abriendo las cajas que hay. Faltan ${missing} de ${part.label}.`);
      }
      await tx.salesOrderLine.update({ where: { id: line.id }, data: { backorderQty: 0 } });
    }
  }

  private lineData(l: { variantId: string; quantity: number; unitPrice: number; discountPct: number; unitCost: number; lineTotal: number }) {
    return {
      variantId: l.variantId,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPct: l.discountPct,
      unitCost: l.unitCost,
      lineTotal: l.lineTotal,
    };
  }

  private async findOrder(tx: Tx, id: string) {
    // Bloquea el pedido: dos confirmaciones simultáneas no pueden reservar dos veces.
    await tx.$queryRaw`SELECT id FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.salesOrder.findFirst({
      where: { id },
      include: { lines: { include: { allocations: { include: { stockItem: { select: { variantId: true, variant: { select: { currentCost: true } } } } } }, variant: { select: { sku: true, name: true, product: { select: { name: true } } } } } } },
    });
    if (!order) throw new NotFoundError('Pedido', id);
    this.assertBranch(order.branchId);
    return order;
  }

  private async setStatus(tx: Tx, order: { id: string; status: OrderStatus }, to: OrderStatus, extra: Record<string, unknown>, reason?: string) {
    await tx.salesOrder.update({
      where: { id: order.id },
      data: {
        ...extra,
        status: to,
        version: { increment: 1 },
        statusHistory: { create: { from: order.status, to, changedBy: RequestContextStore.get().actor, reason } },
      },
    });
  }

  private emit(scope: UowScope, type: 'order.confirmed' | 'order.dispatched' | 'order.delivered' | 'order.cancelled', order: { id: string; customerId: string; total: unknown; number: string }, extra: Record<string, unknown>) {
    const events = new OrderEvents();
    events.emit(new DomainEvent(type, 'order', order.id, { orderId: order.id, number: order.number, customerId: order.customerId, total: Number(order.total), ...extra }));
    scope.track(events);
  }

  private assertTransition(from: string, to: string) {
    if (!TRANSITIONS[from]?.includes(to)) {
      throw new BusinessRuleError(`Un pedido ${STATUS_LABEL[from] ?? from} no puede pasar a ${STATUS_LABEL[to] ?? to}`);
    }
  }

  private async assertWarehouse(tx: Tx, warehouseId: string, branchId: string) {
    const w = await tx.warehouse.findFirst({ where: { id: warehouseId, isActive: true }, select: { branchId: true } });
    if (!w) throw new NotFoundError('Depósito', warehouseId);
    if (w.branchId !== branchId) throw new BusinessRuleError('El depósito no pertenece a la sucursal del pedido');
  }

  private assertBranch(branchId: string) {
    const { branchScope } = RequestContextStore.get();
    if (branchScope.length && !branchScope.includes(branchId)) {
      throw new BusinessRuleError('No tenés acceso a esa sucursal');
    }
  }
}
