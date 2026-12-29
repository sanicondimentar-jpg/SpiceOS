import { Injectable } from '@nestjs/common';
import type { Lead } from '@prisma/client';
import type { CreateProspectInput, ProspectContactInput, ProspectListQuery, ProspectStatus, UpdateProspectInput } from '@spiceos/contracts';
import { BusinessRuleError, NotFoundError } from '../../shared/domain/errors';
import type { Tx } from '../../shared/prisma/prisma.service';
import { RequestContextStore } from '../../shared/tenancy/request-context';
import { UnitOfWork } from '../../shared/unit-of-work';
import { normalizePhone, phoneVariants } from '../crm/domain/customer';
import { compareProspects, effectiveStatus, matchesQuery, todayAr } from './prospect-rules';

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00Z`) : s === null ? null : undefined);

/**
 * Potenciales clientes (tabla leads): los que se cargan a mano y los números desconocidos que escriben por WhatsApp.
 * Seguimiento con estado, próximo contacto e historial de contactos (activities con entity_type 'lead').
 */
@Injectable()
export class ProspectsService {
  constructor(private readonly uow: UnitOfWork) {}

  async list(query: ProspectListQuery) {
    const today = todayAr();
    const rows = await this.uow.read((tx) => this.load(tx));
    const filtered = rows.filter((r) => matchesQuery(r, query, today)).sort((a, b) => compareProspects(a, b, today));
    const counts: Record<ProspectStatus | 'DUE' | 'ALL', number> = { ALL: rows.length, DUE: 0, NEW: 0, CONTACTED: 0, QUALIFIED: 0, CONVERTED: 0, DISCARDED: 0 };
    for (const r of rows) {
      counts[r.status]++;
      if (matchesQuery(r, { status: 'DUE' }, today)) counts.DUE++;
    }
    const distinct = (k: 'industry' | 'zone') => [...new Set(rows.map((r) => r[k]?.trim()).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'es'));
    return { today, counts, industries: distinct('industry'), zones: distinct('zone'), items: filtered };
  }

  async get(id: string) {
    return this.uow.read(async (tx) => {
      const rows = await this.load(tx, id);
      if (!rows.length) throw new NotFoundError('Potencial cliente', id);
      const history = await tx.activity.findMany({ where: { entityType: 'lead', entityId: id }, orderBy: { occurredAt: 'desc' }, take: 30 });
      const userIds = [...new Set(history.map((h) => h.userId).filter((x): x is string => !!x))];
      const users = userIds.length ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
      const names = new Map(users.map((u) => [u.id, u.fullName]));
      return {
        ...rows[0],
        history: history.map((h) => ({ id: h.id, type: h.type, subject: h.subject, body: h.body, occurredAt: h.occurredAt, user: h.userId ? (names.get(h.userId) ?? null) : null })),
      };
    });
  }

  create(input: CreateProspectInput) {
    const ctx = RequestContextStore.get();
    return this.uow.run(async (tx, scope) => {
      const phone = normalizePhone(input.phone);
      if (phone) await this.assertPhoneFree(tx, phone);
      const lead = await tx.lead.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          contactName: input.contactName,
          phone,
          email: input.email,
          industry: input.industry,
          zone: input.zone,
          address: input.address,
          source: input.source || 'manual',
          status: input.status,
          notes: input.notes,
          nextContactAt: toDate(input.nextContactAt),
          createdBy: ctx.userId,
        },
      });
      scope.auditLog({ action: 'lead.create', entityType: 'lead', entityId: lead.id, after: input });
      return { id: lead.id };
    });
  }

  update(id: string, input: UpdateProspectInput) {
    return this.uow.run(async (tx, scope) => {
      const before = await tx.lead.findFirst({ where: { id } });
      if (!before) throw new NotFoundError('Potencial cliente', id);
      const phone = input.phone === undefined ? undefined : normalizePhone(input.phone);
      if (phone && phone !== before.phone) await this.assertPhoneFree(tx, phone, id);
      if (input.convertedCustomerId && !(await tx.customer.findFirst({ where: { id: input.convertedCustomerId, deletedAt: null }, select: { id: true } }))) {
        throw new NotFoundError('Cliente', input.convertedCustomerId);
      }
      await tx.lead.update({
        where: { id },
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.contactName !== undefined && { contactName: input.contactName }),
          ...(phone !== undefined && { phone }),
          ...(input.email !== undefined && { email: input.email }),
          ...(input.industry !== undefined && { industry: input.industry }),
          ...(input.zone !== undefined && { zone: input.zone }),
          ...(input.address !== undefined && { address: input.address }),
          ...(input.source !== undefined && { source: input.source }),
          ...(input.notes !== undefined && { notes: input.notes }),
          ...(input.nextContactAt !== undefined && { nextContactAt: toDate(input.nextContactAt) }),
          ...(input.status !== undefined && { status: input.status }),
          ...(input.convertedCustomerId !== undefined && { convertedCustomerId: input.convertedCustomerId, ...(input.convertedCustomerId && { status: 'CONVERTED' as const }) }),
          // Ya compró o se descartó: no hay próximo contacto.
          ...((input.status === 'CONVERTED' || input.status === 'DISCARDED' || input.convertedCustomerId) && { nextContactAt: null }),
        },
      });
      if (input.status && input.status !== before.status) await this.log(tx, id, 'NOTE', `Estado: ${STATUS_TEXT[input.status]}`);
      scope.auditLog({ action: 'lead.update', entityType: 'lead', entityId: id, before: pick(before), after: input });
      return { id };
    });
  }

  /** Registra que se lo contactó (llamada, visita, WhatsApp, muestra) con una nota y el próximo contacto. */
  contact(id: string, input: ProspectContactInput & { type?: 'CALL' | 'VISIT' | 'WHATSAPP' | 'SAMPLE_SENT' | 'NOTE' }) {
    return this.uow.run(async (tx, scope) => {
      const lead = await tx.lead.findFirst({ where: { id } });
      if (!lead) throw new NotFoundError('Potencial cliente', id);
      const status = input.status ?? (lead.status === 'NEW' ? 'CONTACTED' : lead.status);
      await tx.lead.update({
        where: { id },
        data: {
          status,
          lastContactAt: new Date(),
          nextContactAt: status === 'DISCARDED' ? null : (toDate(input.nextContactAt) ?? null),
        },
      });
      const type = input.type ?? 'NOTE';
      await this.log(tx, id, type, `${TYPE_TEXT[type]}${status !== lead.status ? ` · ${STATUS_TEXT[status]}` : ''}`, input.note);
      scope.auditLog({ action: 'lead.contact', entityType: 'lead', entityId: id, after: input });
      return { id };
    });
  }

  private async log(tx: Tx, leadId: string, type: 'CALL' | 'VISIT' | 'WHATSAPP' | 'SAMPLE_SENT' | 'NOTE', subject: string, body?: string) {
    const ctx = RequestContextStore.get();
    await tx.activity.create({ data: { tenantId: ctx.tenantId, type, subject, body: body || null, entityType: 'lead', entityId: leadId, userId: ctx.userId } });
  }

  /** No dos potenciales con el mismo número (el de WhatsApp se crea solo). */
  private async assertPhoneFree(tx: Tx, phone: string, exceptId?: string) {
    const other = await tx.lead.findFirst({ where: { phone: { in: phoneVariants(phone) }, ...(exceptId && { id: { not: exceptId } }) }, select: { name: true } });
    if (other) throw new BusinessRuleError(`Ese teléfono ya está cargado como potencial cliente: ${other.name}`);
  }

  /** Potenciales con su chat, su ficha de cliente si el número ya es de un cliente, y sin los números de proveedores. */
  private async load(tx: Tx, id?: string) {
    const leads = await tx.lead.findMany({ where: id ? { id } : {}, orderBy: { createdAt: 'desc' }, take: 2000 });
    const phones = [...new Set(leads.flatMap((l) => phoneVariants(l.phone)))];
    const [suppliers, customers, conversations] = await Promise.all([
      tx.supplier.findMany({ select: { phone: true, receiptPhones: true } }),
      tx.customer.findMany({
        where: { deletedAt: null, OR: [{ id: { in: leads.map((l) => l.convertedCustomerId).filter((x): x is string => !!x) } }, ...(phones.length ? [{ phone: { in: phones } }] : [])] },
        select: { id: true, legalName: true, tradeName: true, phone: true, _count: { select: { orders: { where: { status: { notIn: ['CANCELLED', 'PENDING_REVIEW', 'DRAFT'] } } } } } },
      }),
      tx.conversation.findMany({ where: { leadId: { in: leads.map((l) => l.id) } }, select: { id: true, leadId: true, lastMessageAt: true } }),
    ]);
    const supplierPhones = new Set(suppliers.flatMap((s) => [s.phone, ...s.receiptPhones]).flatMap((p) => phoneVariants(p)));
    const byPhone = new Map(customers.flatMap((c) => phoneVariants(c.phone).map((p) => [p, c] as const)));
    const byId = new Map(customers.map((c) => [c.id, c]));
    const chats = new Map(conversations.map((c) => [c.leadId, c]));
    return leads
      .filter((l) => l.source !== 'whatsapp' || !supplierPhones.has(normalizePhone(l.phone) ?? ''))
      .map((l) => {
        const c = (l.convertedCustomerId && byId.get(l.convertedCustomerId)) || (l.phone ? byPhone.get(normalizePhone(l.phone) ?? '') : undefined) || null;
        const chat = chats.get(l.id);
        return view(l, c ? { id: c.id, name: c.tradeName ?? c.legalName, orders: c._count.orders } : null, chat ? { id: chat.id, lastMessageAt: chat.lastMessageAt } : null);
      });
  }
}

const STATUS_TEXT: Record<ProspectStatus, string> = { NEW: 'Sin contactar', CONTACTED: 'Contactado', QUALIFIED: 'Interesado', CONVERTED: 'Ya compró', DISCARDED: 'Descartado' };
const TYPE_TEXT = { CALL: 'Llamada', VISIT: 'Visita', WHATSAPP: 'WhatsApp', SAMPLE_SENT: 'Muestra enviada', NOTE: 'Nota' } as const;

function pick(l: Lead) {
  return { name: l.name, phone: l.phone, status: l.status, industry: l.industry, zone: l.zone, nextContactAt: day(l.nextContactAt) };
}

function view(l: Lead, customer: { id: string; name: string; orders: number } | null, chat: { id: string; lastMessageAt: Date | null } | null) {
  return {
    id: l.id,
    name: l.name,
    contactName: l.contactName,
    phone: l.phone,
    email: l.email,
    industry: l.industry,
    zone: l.zone,
    address: l.address,
    source: l.source,
    status: effectiveStatus(l.status, customer?.orders ?? null),
    storedStatus: l.status,
    notes: l.notes,
    nextContactAt: day(l.nextContactAt),
    lastContactAt: l.lastContactAt,
    createdAt: l.createdAt,
    customer,
    chat,
  };
}
