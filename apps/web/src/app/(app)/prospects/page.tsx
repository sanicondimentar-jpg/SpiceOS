'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { CalendarClock, MessageCircle, Phone, Plus, Search, UserPlus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/lib/hooks';
import {
  CONTACT_TYPES,
  PROSPECT_INDUSTRIES,
  PROSPECT_SOURCE_LABEL,
  PROSPECT_STATUS_LABEL,
  PROSPECT_STATUS_TONE,
  plusDays,
  shortDay,
  useCreateProspect,
  useLogProspectContact,
  useProspect,
  useProspects,
  useUpdateProspect,
  waLink,
  type ContactType,
  type Prospect,
  type ProspectFilter,
  type ProspectStatus,
} from '@/lib/prospects';
import { cn, date } from '@/lib/utils';

const FILTERS: { key: ProspectFilter; label: string; count: keyof NonNullable<ReturnType<typeof useProspects>['data']>['counts'] | null }[] = [
  { key: 'DUE', label: 'Para contactar hoy', count: 'DUE' },
  { key: 'OPEN', label: 'En seguimiento', count: null },
  { key: 'NEW', label: 'Sin contactar', count: 'NEW' },
  { key: 'CONTACTED', label: 'Contactados', count: 'CONTACTED' },
  { key: 'QUALIFIED', label: 'Interesados', count: 'QUALIFIED' },
  { key: 'CONVERTED', label: 'Ya compraron', count: 'CONVERTED' },
  { key: 'DISCARDED', label: 'Descartados', count: 'DISCARDED' },
  { key: '', label: 'Todos', count: 'ALL' },
];

export default function ProspectsPage() {
  return (
    <Suspense>
      <Prospects />
    </Suspense>
  );
}

function Prospects() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selected = params.get('id'); // un id o "nuevo"
  const { data: me } = useMe();
  const canWrite = !!me?.permissions.includes('sales.opportunity.write');
  const [status, setStatus] = useState<ProspectFilter>('OPEN');
  const [q, setQ] = useState('');
  const [industry, setIndustry] = useState('');
  const [zone, setZone] = useState('');
  const { data, isLoading } = useProspects({ status, q, industry, zone });
  const open = (id: string | null) => router.replace(id ? `${pathname}?id=${id}` : pathname, { scroll: false });
  const c = data?.counts;
  const openCount = c ? c.NEW + c.CONTACTED + c.QUALIFIED : 0;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Potenciales clientes</h1>
        {canWrite && (
          <Button className="ml-auto" onClick={() => open('nuevo')}>
            <Plus className="h-4 w-4" /> Nuevo potencial cliente
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        Negocios a los que les queremos vender: los que cargás a mano y los números nuevos que escriben por WhatsApp. Anotá cada contacto y cuándo volver a
        llamar; el día que toca aparecen arriba y en los avisos. Cuando compran, pasan a Clientes.
      </p>

      <div className="flex flex-wrap gap-1" role="group" aria-label="Estado">
        {FILTERS.map((f) => {
          const n = f.count ? c?.[f.count] : f.key === 'OPEN' ? openCount : undefined;
          return (
            <button
              key={f.key || 'all'}
              type="button"
              aria-pressed={status === f.key}
              onClick={() => setStatus(f.key)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs',
                status === f.key ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted',
                f.key === 'DUE' && !!n && status !== 'DUE' && 'border-warning text-warning',
              )}
            >
              {f.label}
              {n !== undefined && <span className="ml-1 tabular-nums opacity-80">{n}</span>}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar por nombre, teléfono o nota" aria-label="Buscar potenciales clientes" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select className="w-auto" aria-label="Rubro" value={industry} onChange={(e) => setIndustry(e.target.value)}>
          <option value="">Todos los rubros</option>
          {data?.industries.map((i) => <option key={i}>{i}</option>)}
        </Select>
        <Select className="w-auto" aria-label="Zona" value={zone} onChange={(e) => setZone(e.target.value)}>
          <option value="">Todas las zonas</option>
          {data?.zones.map((z) => <option key={z}>{z}</option>)}
        </Select>
      </div>

      <div className={cn('grid gap-4', selected && 'lg:grid-cols-[1fr_420px]')}>
        <Card className="overflow-hidden">
          {isLoading && <div className="p-4"><Skeleton className="h-24" /></div>}
          <ul className="divide-y">
            {data?.items.map((p) => (
              <ProspectRow key={p.id} p={p} today={data.today} active={selected === p.id} onOpen={() => open(p.id)} />
            ))}
          </ul>
          {data && !data.items.length && (
            <div className="px-4 py-10 text-center text-sm text-muted-foreground">
              {data.counts.ALL === 0
                ? 'Todavía no hay potenciales clientes. Cargá el primero con "Nuevo potencial cliente"; los números nuevos que escriban por WhatsApp aparecen solos.'
                : status === 'DUE'
                  ? 'No hay nadie para contactar hoy.'
                  : 'No hay potenciales clientes con ese filtro.'}
            </div>
          )}
        </Card>
        {selected && (
          <ProspectPanel key={selected} id={selected === 'nuevo' ? null : selected} canWrite={canWrite} industries={data?.industries ?? []} zones={data?.zones ?? []} onClose={() => open(null)} onCreated={(id) => open(id)} />
        )}
      </div>
    </div>
  );
}

function NextContact({ p, today }: { p: Prospect; today: string }) {
  if (!p.nextContactAt || p.status === 'CONVERTED' || p.status === 'DISCARDED') return null;
  const late = p.nextContactAt < today;
  const due = p.nextContactAt <= today;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', due ? 'font-medium text-warning' : 'text-muted-foreground')}>
      <CalendarClock className="h-3.5 w-3.5" />
      {p.nextContactAt === today ? 'Contactar hoy' : late ? `Atrasado (${shortDay(p.nextContactAt)})` : `Contactar el ${shortDay(p.nextContactAt)}`}
    </span>
  );
}

function ProspectRow({ p, today, active, onOpen }: { p: Prospect; today: string; active: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className={cn('flex w-full flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-muted/50', active && 'bg-primary/5')}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{p.name}</span>
            <Badge tone={PROSPECT_STATUS_TONE[p.status]}>{PROSPECT_STATUS_LABEL[p.status]}</Badge>
            {p.source === 'whatsapp' && <MessageCircle className="h-3.5 w-3.5 text-muted-foreground" aria-label="Escribió por WhatsApp" />}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {[p.industry, p.zone, p.contactName, p.phone].filter(Boolean).join(' · ') || 'Sin datos todavía'}
          </div>
          {p.notes && <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{p.notes}</div>}
        </div>
        <div className="flex flex-col items-end gap-0.5 text-right">
          <NextContact p={p} today={today} />
          {p.lastContactAt && <span className="text-xs text-muted-foreground">Último contacto {date(p.lastContactAt)}</span>}
          {p.customer && <span className="text-xs text-success">Cliente: {p.customer.name}</span>}
        </div>
      </button>
    </li>
  );
}

type FormValues = { name: string; contactName: string; phone: string; email: string; industry: string; zone: string; address: string; source: string; status: ProspectStatus; notes: string; nextContactAt: string };

const empty: FormValues = { name: '', contactName: '', phone: '', email: '', industry: '', zone: '', address: '', source: 'manual', status: 'NEW', notes: '', nextContactAt: '' };

function ProspectPanel({ id, canWrite, industries, zones, onClose, onCreated }: {
  id: string | null;
  canWrite: boolean;
  industries: string[];
  zones: string[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { data: p, isLoading } = useProspect(id);
  const create = useCreateProspect();
  const update = useUpdateProspect();
  const [v, setV] = useState<FormValues>(empty);
  const [editing, setEditing] = useState(!id);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (p) {
      setV({
        name: p.name, contactName: p.contactName ?? '', phone: p.phone ?? '', email: p.email ?? '', industry: p.industry ?? '', zone: p.zone ?? '',
        address: p.address ?? '', source: p.source, status: p.storedStatus, notes: p.notes ?? '', nextContactAt: p.nextContactAt ?? '',
      });
    }
  }, [p]);

  const set = (k: keyof FormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (id) {
        await update.mutateAsync({ id, ...v });
        setEditing(false);
      } else {
        const r = await create.mutateAsync(v);
        onCreated(r.id);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toCustomer = p
    ? `/customers/new?${new URLSearchParams({ lead: p.id, legalName: p.name, ...(p.phone && { phone: p.phone }), ...(p.email && { email: p.email }), ...(p.industry && { industry: p.industry }), ...(p.address && { street: p.address }), ...(p.zone && { city: p.zone }) })}`
    : '';

  return (
    <Card className="h-fit space-y-4 p-4 max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:overflow-y-auto max-lg:rounded-none lg:sticky lg:top-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">{id ? (p?.name ?? '…') : 'Nuevo potencial cliente'}</h2>
          {p && (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge tone={PROSPECT_STATUS_TONE[p.status]}>{PROSPECT_STATUS_LABEL[p.status]}</Badge>
              <span>{PROSPECT_SOURCE_LABEL[p.source] ?? p.source} · desde {date(p.createdAt)}</span>
            </div>
          )}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Cerrar"><X className="h-4 w-4" /></Button>
      </div>

      {id && isLoading && <Skeleton className="h-40" />}

      {p && !editing && (
        <>
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-sm">
            <Row label="Contacto" value={p.contactName} />
            <Row label="Teléfono" value={p.phone} />
            <Row label="Mail" value={p.email} />
            <Row label="Rubro" value={p.industry} />
            <Row label="Zona" value={p.zone} />
            <Row label="Dirección" value={p.address} />
            <Row label="Próximo contacto" value={p.nextContactAt && p.status !== 'CONVERTED' && p.status !== 'DISCARDED' ? shortDay(p.nextContactAt) : null} />
            <Row label="Último contacto" value={p.lastContactAt ? date(p.lastContactAt) : null} />
          </dl>
          {p.notes && <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-sm">{p.notes}</p>}

          <div className="flex flex-wrap gap-2">
            {p.phone && (
              <Button asChild variant="outline" size="sm"><a href={`tel:${p.phone}`}><Phone className="h-3.5 w-3.5" /> Llamar</a></Button>
            )}
            {p.chat ? (
              <Button asChild variant="outline" size="sm"><Link href={`/inbox?c=${p.chat.id}`}><MessageCircle className="h-3.5 w-3.5" /> Ver chat</Link></Button>
            ) : p.phone ? (
              <Button asChild variant="outline" size="sm"><a href={waLink(p.phone)} target="_blank" rel="noreferrer"><MessageCircle className="h-3.5 w-3.5" /> WhatsApp</a></Button>
            ) : null}
            {canWrite && <Button variant="outline" size="sm" onClick={() => setEditing(true)}>Editar datos</Button>}
          </div>

          {p.customer ? (
            <p className="rounded-md border border-success/40 bg-success/10 p-2 text-sm">
              Ya es cliente: <Link href={`/customers/${p.customer.id}`} className="font-medium underline">{p.customer.name}</Link>
              {p.customer.orders ? ` (${p.customer.orders} ${p.customer.orders === 1 ? 'pedido' : 'pedidos'})` : ' (todavía sin pedidos)'}
            </p>
          ) : (
            canWrite && p.status !== 'DISCARDED' && (
              <Button asChild size="sm" variant="secondary"><Link href={toCustomer}><UserPlus className="h-3.5 w-3.5" /> Compró: pasarlo a Clientes</Link></Button>
            )
          )}

          {canWrite && p.status !== 'CONVERTED' && <ContactLogger id={p.id} current={p.storedStatus} />}

          <div>
            <h3 className="mb-2 text-sm font-medium">Historial</h3>
            {p.history.length ? (
              <ul className="space-y-2 text-sm">
                {p.history.map((h) => (
                  <li key={h.id} className="border-l-2 pl-3">
                    <div className="text-xs text-muted-foreground">{new Date(h.occurredAt).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}{h.user && ` · ${h.user}`}</div>
                    <div>{h.subject}</div>
                    {h.body && <div className="whitespace-pre-wrap text-muted-foreground">{h.body}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Todavía no hay contactos anotados.</p>
            )}
          </div>
        </>
      )}

      {editing && canWrite && (
        <form onSubmit={save} className="space-y-3">
          <Field label="Nombre del negocio (o de la persona)" htmlFor="p-name"><Input id="p-name" required minLength={2} value={v.name} onChange={set('name')} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Con quién hablar" htmlFor="p-contact"><Input id="p-contact" value={v.contactName} onChange={set('contactName')} /></Field>
            <Field label="Teléfono" htmlFor="p-phone"><Input id="p-phone" type="tel" placeholder="11 5555-4444" value={v.phone} onChange={set('phone')} /></Field>
            <Field label="Rubro" htmlFor="p-industry">
              <Input id="p-industry" list="p-industries" value={v.industry} onChange={set('industry')} placeholder="Rotisería, pizzería…" />
              <datalist id="p-industries">{[...new Set([...PROSPECT_INDUSTRIES, ...industries])].map((i) => <option key={i} value={i} />)}</datalist>
            </Field>
            <Field label="Zona o localidad" htmlFor="p-zone">
              <Input id="p-zone" list="p-zones" value={v.zone} onChange={set('zone')} placeholder="San Isidro, Tigre…" />
              <datalist id="p-zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
            </Field>
            <Field label="Dirección" htmlFor="p-address"><Input id="p-address" value={v.address} onChange={set('address')} /></Field>
            <Field label="Mail" htmlFor="p-email"><Input id="p-email" type="email" value={v.email} onChange={set('email')} /></Field>
            <Field label="Estado" htmlFor="p-status">
              <Select id="p-status" value={v.status} onChange={set('status')}>
                {(['NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'DISCARDED'] as const).map((s) => <option key={s} value={s}>{PROSPECT_STATUS_LABEL[s]}</option>)}
              </Select>
            </Field>
            <Field label="Cómo llegó" htmlFor="p-source">
              <Select id="p-source" value={v.source} onChange={set('source')}>
                {Object.entries(PROSPECT_SOURCE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
            <Field label="Próximo contacto" htmlFor="p-next"><Input id="p-next" type="date" value={v.nextContactAt} onChange={set('nextContactAt')} /></Field>
          </div>
          <Field label="Notas" htmlFor="p-notes">
            <textarea id="p-notes" rows={3} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={v.notes} onChange={set('notes')} placeholder="Qué compra hoy, a quién le compra, qué le interesó…" />
          </Field>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button type="submit" disabled={create.isPending || update.isPending}>{id ? 'Guardar' : 'Agregar'}</Button>
            <Button type="button" variant="ghost" onClick={() => (id ? setEditing(false) : onClose())}>Cancelar</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value || '—'}</dd>
    </>
  );
}

/** Anotar un contacto: tipo, cómo salió, nota y cuándo volver a contactarlo. */
function ContactLogger({ id, current }: { id: string; current: ProspectStatus }) {
  const log = useLogProspectContact();
  const [type, setType] = useState<ContactType>('CALL');
  const [status, setStatus] = useState<'CONTACTED' | 'QUALIFIED' | 'DISCARDED'>(current === 'QUALIFIED' ? 'QUALIFIED' : 'CONTACTED');
  const [note, setNote] = useState('');
  const [next, setNext] = useState(plusDays(7));
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await log.mutateAsync({ id, type, status, note: note.trim() || undefined, nextContactAt: status === 'DISCARDED' ? null : next || null });
      setNote('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2 rounded-md border p-3">
      <h3 className="text-sm font-medium">Anotar contacto</h3>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Tipo de contacto">
        {CONTACT_TYPES.map((t) => (
          <button key={t.key} type="button" aria-pressed={type === t.key} onClick={() => setType(t.key)}
            className={cn('rounded-full border px-2.5 py-0.5 text-xs', type === t.key ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>
            {t.label}
          </button>
        ))}
      </div>
      <textarea aria-label="Nota del contacto" rows={2} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Cómo salió" />
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Quedó" htmlFor="c-status">
          <Select id="c-status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="CONTACTED">Contactado</option>
            <option value="QUALIFIED">Interesado</option>
            <option value="DISCARDED">Descartado (no le interesa)</option>
          </Select>
        </Field>
        {status !== 'DISCARDED' && (
          <Field label="Volver a contactar" htmlFor="c-next">
            <Input id="c-next" type="date" value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
        )}
      </div>
      {status !== 'DISCARDED' && (
        <div className="flex flex-wrap gap-1 text-xs">
          {[['Mañana', 1], ['En 3 días', 3], ['En una semana', 7], ['En 15 días', 15], ['En un mes', 30]].map(([l, n]) => (
            <button key={l} type="button" className="rounded border px-2 py-0.5 hover:bg-muted" onClick={() => setNext(plusDays(n as number))}>{l}</button>
          ))}
          <button type="button" className="rounded border px-2 py-0.5 hover:bg-muted" onClick={() => setNext('')}>Sin fecha</button>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" size="sm" disabled={log.isPending}>Guardar contacto</Button>
    </form>
  );
}
