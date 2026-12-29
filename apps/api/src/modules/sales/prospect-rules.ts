import type { ProspectListQuery, ProspectStatus } from '@spiceos/contracts';

/** Lo mínimo de un potencial cliente para filtrarlo y ordenarlo. */
export interface ProspectView {
  name: string;
  contactName: string | null;
  phone: string | null;
  industry: string | null;
  zone: string | null;
  notes: string | null;
  status: ProspectStatus;
  nextContactAt: string | null; // YYYY-MM-DD
  createdAt: Date;
}

/**
 * Estado que se muestra: si el número ya es de un cliente con pedidos, "Ya compró"
 * aunque nadie lo haya marcado (por ejemplo, compró por la web o lo cargaron a mano en Clientes).
 */
export function effectiveStatus(status: ProspectStatus, customerOrders: number | null): ProspectStatus {
  if (status === 'DISCARDED' || status === 'CONVERTED') return status;
  return customerOrders && customerOrders > 0 ? 'CONVERTED' : status;
}

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Toca contactarlo: no compró ni se descartó y el próximo contacto es hoy o ya pasó. */
export function isDue(p: Pick<ProspectView, 'status' | 'nextContactAt'>, today: string): boolean {
  return (p.status === 'NEW' || p.status === 'CONTACTED' || p.status === 'QUALIFIED') && !!p.nextContactAt && p.nextContactAt <= today;
}

export function matchesQuery(p: ProspectView, q: ProspectListQuery, today: string): boolean {
  if (q.status === 'OPEN' && (p.status === 'CONVERTED' || p.status === 'DISCARDED')) return false;
  if (q.status === 'DUE' && !isDue(p, today)) return false;
  if (q.status && q.status !== 'OPEN' && q.status !== 'DUE' && p.status !== q.status) return false;
  if (q.industry && fold(p.industry ?? '') !== fold(q.industry)) return false;
  if (q.zone && fold(p.zone ?? '') !== fold(q.zone)) return false;
  if (q.q?.trim()) {
    const needle = fold(q.q);
    const digits = q.q.replace(/\D/g, '');
    const hay = fold([p.name, p.contactName, p.industry, p.zone, p.notes].filter(Boolean).join(' '));
    if (!hay.includes(needle) && !(digits.length >= 4 && (p.phone ?? '').replace(/\D/g, '').includes(digits))) return false;
  }
  return true;
}

const ORDER: Record<ProspectStatus, number> = { QUALIFIED: 0, CONTACTED: 1, NEW: 2, CONVERTED: 3, DISCARDED: 4 };

/** Primero los que toca contactar (el más atrasado arriba), después por estado y los más nuevos primero. */
export function compareProspects(a: ProspectView, b: ProspectView, today: string): number {
  const da = isDue(a, today), db = isDue(b, today);
  if (da !== db) return da ? -1 : 1;
  if (da && db) return a.nextContactAt!.localeCompare(b.nextContactAt!);
  const s = ORDER[a.status] - ORDER[b.status];
  if (s) return s;
  if (a.nextContactAt && b.nextContactAt) return a.nextContactAt.localeCompare(b.nextContactAt);
  if (a.nextContactAt !== b.nextContactAt) return a.nextContactAt ? -1 : 1;
  return b.createdAt.getTime() - a.createdAt.getTime();
}

/** Fecha de hoy en Argentina (YYYY-MM-DD), que es donde se trabaja. */
export function todayAr(now = new Date()): string {
  return new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}
