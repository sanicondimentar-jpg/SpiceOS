import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { ALL_PERMISSIONS, PERMISSIONS } from '@spiceos/contracts';
import { BusinessRuleError, NotFoundError } from '../../shared/domain/errors';
import { round2 } from '../../shared/domain/money';
import { SystemPrismaService, type Tx } from '../../shared/prisma/prisma.service';
import { isScheduler } from '../../shared/process-role';
import { RequestContextStore } from '../../shared/tenancy/request-context';
import { normalizeStaffPhone, samePhone } from '../../shared/staff/staff-phone';
import { UnitOfWork } from '../../shared/unit-of-work';
import { WhatsappClient } from '../messaging/whatsapp.client';
import { asDate, daysBetween, dueNotices, shortDay, todayAr, waNumber } from './collection-math';
import { CollectionsService, type Settings } from './collections.service';

const SENDER = 'system:cobranza';
const money = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;
const plain = (n: number) => Math.round(n).toLocaleString('es-AR');

interface OpenItem {
  id: string;
  customerId: string;
  customer: string;
  phone: string | null;
  label: string;
  dueDate: Date;
  balance: number;
  done: Set<string>;
}

/** El aviso al cliente quedó esperando que lo apruebe un autorizado. */
export const AWAITING = 'AWAITING_APPROVAL';
/** Estados con los que un aviso ya no se vuelve a mandar ni a pedir solo. */
const SETTLED = ['SENT', 'SKIPPED', AWAITING, 'REJECTED'];

/**
 * Avisos de cobranza por WhatsApp, todos los días a las 9 (hora argentina):
 * - a los autorizados (quienes tienen "Autorizar avisos de deuda", hoy Nacho y Francisco, más el
 *   celular de Configuración → Cobranza), los días configurados antes del vencimiento (10) y al vencer;
 * - al cliente, recién cuando uno de los autorizados lo aprueba (pedido de Nacho, 29/12/2026): al vencer
 *   el recordatorio queda "esperando autorización" en Cobranza y en el aviso a los autorizados.
 * Cada aviso sale una sola vez por deuda; si falla se reintenta al día siguiente.
 * Fuera de la ventana de 24 h de Meta solo se puede escribir con una plantilla aprobada.
 */
@Injectable()
export class CollectionRemindersService {
  private readonly logger = new Logger(CollectionRemindersService.name);

  constructor(
    private readonly system: SystemPrismaService,
    private readonly uow: UnitOfWork,
    private readonly whatsapp: WhatsappClient,
    private readonly collections: CollectionsService,
  ) {}

  @Cron('0 12 * * *') // 9:00 en Argentina
  async daily(): Promise<void> {
    if (!isScheduler()) return;
    const accounts = await this.system.whatsappAccount.findMany({ where: { connectedAt: { not: null } }, select: { tenantId: true } });
    for (const tenantId of new Set(accounts.map((a) => a.tenantId))) {
      await RequestContextStore.run(ctxFor(tenantId), () =>
        this.run().catch((e) => this.logger.error(`Avisos de cobranza: ${(e as Error).message}`)),
      );
    }
  }

  /** Corre los avisos del día para la empresa actual (también desde el botón "Mandar avisos de hoy"). */
  async run(): Promise<{ sent: number; failed: number; awaiting: number; pending: string[] }> {
    const { settings, items, recipients } = await this.uow.read(async (tx) => ({
      settings: await this.collections.settings(tx),
      items: await this.openItems(tx),
      recipients: await this.authorizers(tx),
    }));
    const pending: string[] = [];
    if (!settings.remindersEnabled) return { sent: 0, failed: 0, awaiting: 0, pending: ['Los avisos automáticos están apagados'] };
    const connected = await this.uow.read((tx) => tx.whatsappAccount.count({ where: { connectedAt: { not: null } } }));
    if (!connected) return { sent: 0, failed: 0, awaiting: 0, pending: ['WhatsApp no está conectado'] };
    const phones = ownerPhones(settings.notifyPhone, recipients);
    if (!phones.length) pending.push('Nadie recibe los avisos: cargá el celular de los autorizados en Configuración → Usuarios y permisos, o en Configuración → Cobranza');
    const today = asDate(todayAr());
    let sent = 0;
    let failed = 0;
    let awaiting = 0;
    for (const item of items) {
      for (const kind of dueNotices(item.dueDate, today, settings.daysBefore)) {
        if (item.done.has(kind)) continue;
        if (kind === 'CUSTOMER_DUE') {
          // No sale solo: espera que un autorizado lo apruebe (en Cobranza o respondiendo por WhatsApp).
          await this.record(item.id, kind, item.phone ? AWAITING : 'SKIPPED', item.phone, item.phone ? null : 'El cliente no tiene teléfono');
          if (item.phone) awaiting++;
          continue;
        }
        if (!phones.length) continue;
        const errors: string[] = [];
        for (const phone of phones) {
          try {
            await this.send(settings, phone, ownerMessage(item, today, kind), null);
          } catch (e) {
            errors.push(`${phone}: ${(e as Error).message}`);
          }
        }
        const ok = errors.length < phones.length;
        await this.record(item.id, kind, ok ? 'SENT' : 'FAILED', phones.join(', '), errors.length ? errors.join(' · ') : null);
        if (ok) sent++;
        else failed++;
      }
    }
    if (sent || failed || awaiting) this.logger.log(`Avisos de cobranza: ${sent} enviados, ${failed} con error, ${awaiting} esperando autorización`);
    return { sent, failed, awaiting, pending };
  }

  /**
   * Un autorizado aprueba el recordatorio al cliente (el que quedó esperando al vencer, o uno a pedido desde
   * la cuenta del cliente) y sale en el momento. Solo con el permiso "Autorizar avisos de deuda".
   */
  async approveCustomerNotice(chargeId: string) {
    this.assertCanAuthorize();
    const { settings, item, waiting } = await this.uow.read(async (tx) => ({
      settings: await this.collections.settings(tx),
      item: (await this.openItems(tx, chargeId))[0],
      waiting: await tx.collectionNotice.findFirst({ where: { chargeId, kind: 'CUSTOMER_DUE', status: { in: [AWAITING, 'FAILED'] } }, select: { id: true } }),
    }));
    if (!item) throw new NotFoundError('Deuda con saldo', chargeId);
    if (!item.phone) throw new BusinessRuleError('El cliente no tiene teléfono en la ficha');
    const kind = waiting ? 'CUSTOMER_DUE' : 'CUSTOMER_MANUAL';
    const by = await this.actorName();
    try {
      await this.send(settings, item.phone, customerMessage(item, asDate(todayAr())), item.customerId);
    } catch (e) {
      if (waiting) await this.record(item.id, kind, 'FAILED', item.phone, (e as Error).message, false, by);
      throw new BusinessRuleError((e as Error).message);
    }
    await this.record(item.id, kind, 'SENT', item.phone, null, !waiting, by);
    return { ok: true, customer: item.customer, balance: item.balance, label: item.label };
  }

  /** Un autorizado decide no mandarle el recordatorio al cliente: deja de figurar como pendiente. */
  async rejectCustomerNotice(chargeId: string) {
    this.assertCanAuthorize();
    const by = await this.actorName();
    const ctx = RequestContextStore.get();
    return this.uow.run(async (tx, scope) => {
      const n = await tx.collectionNotice.findFirst({ where: { chargeId, kind: 'CUSTOMER_DUE', status: { in: [AWAITING, 'FAILED'] } } });
      if (!n) throw new NotFoundError('Aviso esperando autorización', chargeId);
      await tx.collectionNotice.update({ where: { id: n.id }, data: { status: 'REJECTED', decidedBy: by, error: null, createdAt: new Date() } });
      scope.auditLog({ action: 'collection_notice.reject', entityType: 'customer_charge', entityId: chargeId, after: { by: ctx.actor } });
      return { ok: true };
    });
  }

  /** Recordatorios al cliente que esperan autorización (para Cobranza y el asistente interno). */
  awaitingApproval() {
    return this.uow.read(async (tx) => {
      const rows = await tx.collectionNotice.findMany({
        where: { kind: 'CUSTOMER_DUE', status: AWAITING, charge: { cancelledAt: null } },
        orderBy: { createdAt: 'asc' },
        select: { chargeId: true, createdAt: true },
      });
      if (!rows.length) return [];
      const items = new Map((await this.openItems(tx, rows.map((r) => r.chargeId))).map((i) => [i.id, i]));
      return rows
        .filter((r) => items.has(r.chargeId))
        .map((r) => {
          const i = items.get(r.chargeId)!;
          return { chargeId: i.id, customerId: i.customerId, customer: i.customer, phone: i.phone, label: i.label, balance: i.balance, dueDate: i.dueDate.toISOString().slice(0, 10), since: r.createdAt.toISOString() };
        });
    });
  }

  private assertCanAuthorize() {
    if (!RequestContextStore.get().permissions.has(PERMISSIONS.receivables.authorize)) {
      throw new BusinessRuleError('Solo los autorizados (hoy Nacho y Francisco) pueden aprobar el aviso de deuda a un cliente');
    }
  }

  private async actorName() {
    const ctx = RequestContextStore.get();
    const u = await this.uow.read((tx) => tx.user.findFirst({ where: { id: ctx.onBehalfOf ?? ctx.userId }, select: { fullName: true } }));
    return u?.fullName ?? ctx.actor;
  }

  /** Usuarios activos con permiso para autorizar y celular cargado: reciben los avisos internos. */
  private async authorizers(tx: Tx): Promise<string[]> {
    const members = await tx.membership.findMany({
      where: { isActive: true, user: { isActive: true, phone: { not: null } }, role: { permissions: { some: { permissionKey: PERMISSIONS.receivables.authorize } } } },
      select: { user: { select: { phone: true } } },
    });
    return members.map((m) => m.user.phone!).filter(Boolean);
  }

  private async openItems(tx: Tx, chargeId?: string | string[]): Promise<OpenItem[]> {
    const rows = await tx.customerCharge.findMany({
      where: { cancelledAt: null, ...(chargeId && { id: Array.isArray(chargeId) ? { in: chargeId } : chargeId }) },
      include: {
        allocations: { where: { payment: { cancelledAt: null } }, select: { amount: true } },
        customer: { select: { legalName: true, tradeName: true, phone: true } },
        notices: { where: { status: { in: SETTLED } }, select: { kind: true } },
      },
    });
    return rows
      .map((c) => ({
        id: c.id,
        customerId: c.customerId,
        customer: c.customer.tradeName ?? c.customer.legalName,
        phone: c.customer.phone,
        label: c.description ? c.description.charAt(0).toLowerCase() + c.description.slice(1) : 'saldo anterior',
        dueDate: c.dueDate,
        balance: round2(Number(c.total) - c.allocations.reduce((s, a) => s + Number(a.amount), 0)),
        done: new Set(c.notices.map((n) => n.kind)),
      }))
      .filter((c) => c.balance > 0.005);
  }

  /** Texto libre si el chat está abierto (últimas 24 h); si no, la plantilla aprobada. Queda en la bandeja. */
  private async send(settings: Settings, phone: string, msg: { text: string; template: 'owner' | 'customer'; params: string[] }, customerId: string | null) {
    const to = waNumber(phone);
    if (!to) throw new Error(`Teléfono inválido: ${phone}`);
    const account = await this.uow.read((tx) => tx.whatsappAccount.findFirst({ where: { connectedAt: { not: null } } }));
    if (!account) throw new Error('WhatsApp no está conectado');
    const conv = await this.uow.read(async (tx) => {
      const candidates = await tx.conversation.findMany({ where: { accountId: account.id, waContactId: { endsWith: to.slice(-10) } }, orderBy: { lastMessageAt: 'desc' }, take: 1 });
      return candidates[0] ?? null;
    });
    const waContact = conv?.waContactId ?? to;
    const open = !!conv?.windowExpiresAt && conv.windowExpiresAt > new Date();
    const template = msg.template === 'owner' ? settings.ownerTemplate : settings.customerTemplate;
    let waId: string;
    let body: string;
    if (open) {
      waId = await this.whatsapp.sendText(account, waContact, msg.text);
      body = msg.text;
    } else if (template) {
      waId = await this.whatsapp.sendTemplate(account, waContact, template, settings.templateLang, msg.params);
      body = msg.text;
    } else {
      throw new Error(
        `Pasaron más de 24 h desde el último mensaje de ${msg.template === 'owner' ? 'ese teléfono' : 'el cliente'}: WhatsApp solo deja escribir con una plantilla aprobada. Cargala en Configuración → Cobranza.`,
      );
    }
    const ctx = RequestContextStore.get();
    await this.uow.run(async (tx) => {
      const now = new Date();
      const c =
        conv ??
        (await tx.conversation.create({
          data: { tenantId: ctx.tenantId, accountId: account.id, waContactId: waContact, customerId, status: 'CLOSED', lastMessageAt: now },
        }));
      await tx.message.create({
        data: { tenantId: ctx.tenantId, conversationId: c.id, waMessageId: waId, direction: 'OUTBOUND', type: open ? 'text' : 'template', body, status: 'SENT', sentBy: SENDER, sentAt: now },
      });
      await tx.conversation.update({ where: { id: c.id }, data: { lastMessageAt: now } });
    });
  }

  private async record(chargeId: string, kind: string, status: string, toPhone: string | null, error: string | null, append = false, decidedBy: string | null = null) {
    const ctx = RequestContextStore.get();
    await this.uow.run(async (tx) => {
      const data = { status, toPhone, error: error?.slice(0, 500) ?? null, decidedBy, createdAt: new Date() };
      if (append) await tx.collectionNotice.deleteMany({ where: { chargeId, kind } });
      await tx.collectionNotice.upsert({
        where: { chargeId_kind: { chargeId, kind } },
        create: { tenantId: ctx.tenantId, chargeId, kind, ...data },
        update: data,
      });
    });
  }

}

function ownerMessage(item: OpenItem, today: Date, kind: string) {
  const days = daysBetween(today, item.dueDate);
  const when = kind === 'OWNER_BEFORE' ? `vence el ${shortDay(item.dueDate)} (en ${days} ${days === 1 ? 'día' : 'días'})` : days === 0 ? 'vence hoy' : `venció el ${shortDay(item.dueDate)}`;
  const tail =
    kind === 'OWNER_DUE'
      ? item.phone
        ? ` El recordatorio al cliente espera autorización: aprobalo en SpiceOS (Cobranza) o respondé acá "autorizo el aviso a ${item.customer}".`
        : ' El cliente no tiene teléfono cargado.'
      : '';
  return {
    text: `Cobranza: ${item.customer} debe ${money(item.balance)} del ${item.label}, que ${when}.${tail}`,
    template: 'owner' as const,
    // Plantilla: "el cliente {{1}} tiene un saldo de ${{2}} por {{3}} que vence el {{4}}"
    params: [item.customer, plain(item.balance), item.label, shortDay(item.dueDate)],
  };
}

function customerMessage(item: OpenItem, today: Date) {
  const days = daysBetween(today, item.dueDate);
  const when = days > 0 ? `vence el ${shortDay(item.dueDate)}` : days === 0 ? 'vence hoy' : `venció el ${shortDay(item.dueDate)}`;
  return {
    text: `Hola ${item.customer}, te recordamos que el saldo de ${money(item.balance)} del ${item.label} ${when}. Si ya lo pagaste, avisanos así lo registramos. ¡Gracias!`,
    template: 'customer' as const,
    // Plantilla: "Hola {{1}}, te recordamos que tenés un saldo pendiente de ${{2}} por {{3}}, con vencimiento el {{4}}."
    params: [item.customer, plain(item.balance), item.label, shortDay(item.dueDate)],
  };
}

function ctxFor(tenantId: string) {
  return {
    tenantId,
    userId: '00000000-0000-0000-0000-000000000000',
    actor: SENDER,
    actorType: 'INTEGRATION' as const,
    roleKey: 'system',
    permissions: new Set(ALL_PERMISSIONS),
    branchScope: [],
    maxDiscount: 0,
    correlationId: randomUUID(),
  };
}

/** Celulares que reciben los avisos internos: los autorizados y el de Configuración → Cobranza, sin repetir. */
export function ownerPhones(notifyPhone: string | null, authorizers: string[]): string[] {
  const out: string[] = [];
  for (const raw of [...authorizers, ...(notifyPhone ? [notifyPhone] : [])]) {
    const p = normalizeStaffPhone(raw) ?? waNumber(raw);
    if (p && !out.some((x) => samePhone(x, p))) out.push(p);
  }
  return out;
}
