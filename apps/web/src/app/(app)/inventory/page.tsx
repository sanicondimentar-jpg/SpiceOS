'use client';

import Link from 'next/link';
import { Fragment, useState } from 'react';
import { Boxes, ChevronDown, ChevronRight, History, PackageOpen, PackagePlus, Search, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Select } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/lib/hooks';
import { optNumber } from '@/lib/form';
import { useAdjustStock, useAssembleKits, useAssemblyPlan, useBreakPack, useStock, useVariantStock, useWarehouses, type StockRow } from '@/lib/inventory';
import { useRecommendations } from '@/lib/recommendations';
import { cn, date, money, number } from '@/lib/utils';

export default function InventoryPage() {
  const { data: warehouses } = useWarehouses();
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [breaking, setBreaking] = useState(false);
  const [assembling, setAssembling] = useState(false);
  const { data: rows, isLoading } = useStock({ warehouseId: warehouseId || undefined, q, onlyLow });
  // Primero lo que hay en existencia y abajo lo que está en 0; dentro de cada grupo se mantiene el orden que manda la API.
  const data = rows && [...rows.filter((r) => r.onHand > 0), ...rows.filter((r) => !(r.onHand > 0))];
  const { data: me } = useMe();
  const canAdjust = !!me?.permissions.includes('inventory.stock.adjust');
  const canSeeCost = !!me?.permissions.includes('catalog.cost.read');
  const totalValue = data?.reduce((s, r) => s + (r.value ?? 0), 0) ?? 0;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Inventario</h1>
        {canSeeCost && data && <span className="text-sm text-muted-foreground">Valorizado a costo: {money(totalValue)}</span>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm"><Link href="/inventory/movements"><History className="h-4 w-4" /> Movimientos</Link></Button>
          {canAdjust && (
            <>
              <Button asChild variant="outline" size="sm" className="hidden sm:inline-flex"><Link href="/imports?kind=stock"><Upload className="h-4 w-4" /> Cargar stock inicial</Link></Button>
              <Button variant="outline" size="sm" onClick={() => setBreaking((v) => !v)}><PackageOpen className="h-4 w-4" /> Abrir cajas</Button>
              <Button variant="outline" size="sm" onClick={() => setAssembling((v) => !v)}><Boxes className="h-4 w-4" /> Armar combos</Button>
              <Button asChild size="sm"><Link href="/inventory/receive"><PackagePlus className="h-4 w-4" /> Ingreso de mercadería</Link></Button>
            </>
          )}
        </div>
      </div>

      {assembling && warehouses && <AssembleKits warehouses={warehouses} defaultWarehouse={warehouseId || warehouses[0]?.id} onClose={() => setAssembling(false)} />}
      {breaking && warehouses && <BreakPack warehouses={warehouses} defaultWarehouse={warehouseId || warehouses[0]?.id} onClose={() => setBreaking(false)} />}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-md">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Buscar por producto o SKU" aria-label="Buscar en inventario" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {warehouses && warehouses.length > 1 && (
          <Select aria-label="Depósito" className="w-56" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            <option value="">Todos los depósitos</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Solo para reponer
        </label>
      </div>

      {/* Celular: tarjetas; al tocar una se ven los vencimientos y se puede ajustar o contar. Compu: tabla. */}
      <div className="space-y-2 md:hidden">
        {isLoading && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
        {data?.map((r) => (
          <div key={r.variantId} className={cn('rounded-lg border bg-card', open === r.variantId && 'ring-1 ring-primary/30')}>
            <button className="flex w-full items-center gap-3 p-3 text-left" onClick={() => setOpen(open === r.variantId ? null : r.variantId)} aria-expanded={open === r.variantId}>
              <div className="min-w-0 flex-1">
                <div className="font-medium leading-snug">{r.name}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="font-mono">{r.sku}</span>
                  {r.reserved > 0 && <span>· {number(r.reserved)} reservado</span>}
                  {r.nextExpiry && <span>· vence</span>}
                  {r.nextExpiry && <Expiry value={r.nextExpiry} />}
                </div>
              </div>
              <div className="text-right">
                <div className="text-lg font-semibold tabular-nums leading-none">{number(r.available)}</div>
                <div className="mt-1 text-[11px] text-muted-foreground">disponible</div>
                {r.low && <Badge tone={r.available <= 0 ? 'bad' : 'warn'} className="mt-1">{r.available <= 0 ? 'sin stock' : 'reponer'}</Badge>}
              </div>
              {open === r.variantId ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
            </button>
            {open === r.variantId && <div className="border-t bg-muted/30 p-3"><Lots row={r} canAdjust={canAdjust} /></div>}
          </div>
        ))}
        {data?.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{onlyLow ? 'No hay productos para reponer.' : 'Sin resultados.'}</p>}
      </div>

      <Card className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="border-b text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-8 px-2 py-3" />
              <th className="px-4 py-3 font-medium">Producto</th>
              <th className="px-4 py-3 font-medium">SKU</th>
              <th className="px-4 py-3 text-right font-medium">Existente</th>
              <th className="px-4 py-3 text-right font-medium">Reservado</th>
              <th className="px-4 py-3 text-right font-medium">Disponible</th>
              <th className="px-4 py-3 font-medium">Próximo vencimiento</th>
              {canSeeCost && <th className="px-4 py-3 text-right font-medium">Valor</th>}
            </tr>
          </thead>
          <tbody>
            {isLoading && Array.from({ length: 8 }).map((_, i) => <tr key={i} className="border-b"><td colSpan={8} className="px-4 py-3"><Skeleton className="h-5 w-full" /></td></tr>)}
            {data?.map((r) => (
              <Fragment key={r.variantId}>
                <tr className={cn('cursor-pointer border-b hover:bg-accent/40', open === r.variantId && 'bg-accent/30')} onClick={() => setOpen(open === r.variantId ? null : r.variantId)}>
                  <td className="px-2 py-2 text-muted-foreground">{open === r.variantId ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="px-4 py-2">{r.name}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.sku}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{number(r.onHand)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">{r.reserved ? number(r.reserved) : '—'}</td>
                  <td className="px-4 py-2 text-right">
                    <span className="tabular-nums">{number(r.available)}</span>
                    {r.low && <Badge tone={r.available <= 0 ? 'bad' : 'warn'} className="ml-2">{r.available <= 0 ? 'sin stock' : 'reponer'}</Badge>}
                  </td>
                  <td className="px-4 py-2"><Expiry value={r.nextExpiry} /></td>
                  {canSeeCost && <td className="px-4 py-2 text-right tabular-nums">{money(r.value)}</td>}
                </tr>
                {open === r.variantId && (
                  <tr className="border-b bg-muted/30">
                    <td colSpan={8} className="px-6 py-3"><Lots row={r} canAdjust={canAdjust} /></td>
                  </tr>
                )}
              </Fragment>
            ))}
            {data?.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">{onlyLow ? 'No hay productos para reponer.' : 'Sin resultados.'}</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function Expiry({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  const days = (new Date(value).getTime() - Date.now()) / 864e5;
  return <Badge tone={days < 0 ? 'bad' : days < 60 ? 'warn' : 'neutral'}>{days < 0 ? 'vencido' : date(value)}</Badge>;
}

/** Saldos por lote de una presentación, con ajuste o conteo por lote. */
function Lots({ row, canAdjust }: { row: StockRow; canAdjust: boolean }) {
  const { data, isLoading } = useVariantStock(row.variantId);
  const adjust = useAdjustStock();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ mode: 'count' as 'count' | 'delta' | 'waste', quantity: '', reason: '' });
  if (isLoading || !data) return <Skeleton className="h-10 w-full" />;
  if (!data.lots.length) return <p className="text-sm text-muted-foreground">Sin stock. <Link className="underline" href="/inventory/receive">Registrar un ingreso</Link></p>;

  return (
    <div className="space-y-2">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            <th className="py-1 font-medium">Lote</th>
            <th className="py-1 font-medium">Vence</th>
            <th className="hidden py-1 font-medium sm:table-cell">Depósito</th>
            <th className="py-1 text-right font-medium">Existente</th>
            <th className="hidden py-1 text-right font-medium sm:table-cell">Reservado</th>
            <th className="py-1" />
          </tr>
        </thead>
        <tbody>
          {data.lots.map((l) => (
            <Fragment key={l.stockItemId}>
              <tr>
                <td className="py-1 font-mono text-xs">{l.lot ?? 'sin lote'}</td>
                <td className="py-1"><Expiry value={l.expiresAt} /></td>
                <td className="hidden py-1 sm:table-cell">{l.warehouse}</td>
                <td className="py-1 text-right tabular-nums">{number(l.onHand)}</td>
                <td className="hidden py-1 text-right tabular-nums sm:table-cell">{l.reserved ? number(l.reserved) : '—'}</td>
                <td className="py-1 text-right">
                  {canAdjust && editing !== l.stockItemId && (
                    <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setEditing(l.stockItemId); setForm({ mode: 'count', quantity: String(l.onHand), reason: '' }); adjust.reset(); }}>Ajustar</Button>
                  )}
                </td>
              </tr>
              {editing === l.stockItemId && (
                <tr>
                  <td colSpan={6} className="py-2">
                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = optNumber(form.quantity);
                        if (n === undefined || Number.isNaN(n)) return;
                        adjust.mutate(
                          {
                            warehouseId: l.warehouseId,
                            variantId: row.variantId,
                            lotId: l.lotId,
                            type: form.mode === 'waste' ? 'WASTE' : 'ADJUSTMENT',
                            mode: form.mode === 'count' ? 'count' : 'delta',
                            quantity: form.mode === 'waste' ? -Math.abs(n) : n,
                            reason: form.reason,
                          },
                          { onSuccess: () => setEditing(null) },
                        );
                      }}
                    >
                      <Field label="Tipo" htmlFor="adj-mode">
                        <Select id="adj-mode" className="w-full sm:w-44" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as typeof form.mode, quantity: e.target.value === 'count' ? String(l.onHand) : '' })}>
                          <option value="count">Conteo (cantidad real)</option>
                          <option value="delta">Ajuste (+ / −)</option>
                          <option value="waste">Merma (roto, vencido)</option>
                        </Select>
                      </Field>
                      <Field label={form.mode === 'count' ? 'Contado' : 'Cantidad'} htmlFor="adj-qty">
                        <Input id="adj-qty" className="w-28 text-right" inputMode="decimal" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                      </Field>
                      <Field label="Motivo" htmlFor="adj-reason" className="min-w-48 flex-1">
                        <Input id="adj-reason" value={form.reason} placeholder="Conteo mensual, bolsa rota…" onChange={(e) => setForm({ ...form, reason: e.target.value })} />
                      </Field>
                      <Button type="submit" size="sm" className="h-9" disabled={adjust.isPending || form.reason.trim().length < 3}>Guardar</Button>
                      <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => setEditing(null)}>Cancelar</Button>
                      {adjust.error && <p className="w-full text-xs text-destructive">{adjust.error.message}</p>}
                    </form>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      <Link href={`/inventory/movements?variantId=${row.variantId}`} className="text-xs text-muted-foreground underline">Ver movimientos de {row.sku}</Link>
    </div>
  );
}

/** Abrir cajas: la caja sale del stock y entran las unidades sueltas con el mismo lote. */
function BreakPack({ warehouses, defaultWarehouse, onClose }: { warehouses: { id: string; name: string }[]; defaultWarehouse?: string; onClose: () => void }) {
  const [warehouseId, setWarehouseId] = useState(defaultWarehouse ?? '');
  const [fromQ, setFromQ] = useState('');
  const [from, setFrom] = useState<StockRow | null>(null);
  const [to, setTo] = useState<StockRow | null>(null);
  const [packs, setPacks] = useState('1');
  const [units, setUnits] = useState('');
  const breakPack = useBreakPack();
  const { data: boxes } = useStock({ warehouseId, q: fromQ, onlyLow: false });
  const { data: singles } = useStock({ warehouseId, q: from ? `${from.sku}-U` : '__', onlyLow: false });
  const pick = (row: StockRow) => {
    setFrom(row);
    // "Caja 50 sobres × 25 g" → 50 unidades por caja.
    setUnits(row.name.match(/(\d+)\s+(sobres|paquetes|frascos|cartones|unidades)/i)?.[1] ?? '');
    setTo(null);
  };
  const suggestedTo = to ?? singles?.find((s) => s.sku === `${from?.sku}-U`) ?? null;
  const p = Number(packs);
  const u = Number(units);

  return (
    <Card>
      <CardHeader className="flex-row items-center">
        <CardTitle>Abrir cajas para vender sueltos</CardTitle>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose}>Cerrar</Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Depósito" htmlFor="bp-wh">
            <Select id="bp-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Caja que se abre" htmlFor="bp-from" className="lg:col-span-2">
            {from ? (
              <div id="bp-from" className="flex h-9 items-center gap-2 rounded-md border px-3 text-sm">
                <span className="truncate">{from.name}</span>
                <span className="text-xs text-muted-foreground">({number(from.available)} disp.)</span>
                <button type="button" className="ml-auto text-xs underline" onClick={() => setFrom(null)}>cambiar</button>
              </div>
            ) : (
              <div className="relative">
                <Input id="bp-from" placeholder="Buscar caja por nombre o SKU" value={fromQ} onChange={(e) => setFromQ(e.target.value)} autoComplete="off" />
                {fromQ.length >= 2 && (
                  <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md border bg-card shadow-lg">
                    {boxes?.filter((b) => b.available > 0 && !b.sku.endsWith('-U')).slice(0, 20).map((b) => (
                      <li key={b.variantId}>
                        <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-accent" onClick={() => pick(b)}>
                          {b.name} <span className="font-mono text-xs text-muted-foreground">{b.sku} · {number(b.available)} disp.</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </Field>
          <Field label="Presentación suelta" htmlFor="bp-to">
            <div id="bp-to" className={cn('flex h-9 items-center rounded-md border px-3 text-sm', !suggestedTo && 'text-muted-foreground')}>
              {suggestedTo ? `${suggestedTo.sku}` : from ? `No existe ${from.sku}-U` : 'Elegí la caja'}
            </div>
          </Field>
          <Field label="Cajas a abrir" htmlFor="bp-packs">
            <Input id="bp-packs" inputMode="numeric" value={packs} onChange={(e) => setPacks(e.target.value)} />
          </Field>
          <Field label="Unidades por caja" htmlFor="bp-units">
            <Input id="bp-units" inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!from || !suggestedTo || !(p > 0) || !(u > 0) || breakPack.isPending}
            onClick={() =>
              breakPack.mutate(
                { warehouseId, fromVariantId: from!.variantId, toVariantId: suggestedTo!.variantId, packs: p, unitsPerPack: u },
                { onSuccess: () => { setFrom(null); setFromQ(''); } },
              )
            }
          >
            {from && p > 0 && u > 0 ? `Abrir ${p} y sumar ${p * u} sueltos` : 'Abrir cajas'}
          </Button>
          {breakPack.data && !from && <p className="text-sm text-success">Listo: entraron {number(breakPack.data.units)} unidades sueltas.</p>}
          {breakPack.error && <p className="text-sm text-destructive">{breakPack.error.message}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Armar combos por adelantado: usa los sobres sueltos que hay y abre solo las cajas que falten.
 * Antes de confirmar muestra, sobre por sobre, de dónde sale cada uno.
 */
function AssembleKits({ warehouses, defaultWarehouse, onClose }: { warehouses: { id: string; name: string }[]; defaultWarehouse?: string; onClose: () => void }) {
  const [warehouseId, setWarehouseId] = useState(defaultWarehouse ?? '');
  const combos = useRecommendations().data?.combos ?? [];
  const [kitId, setKitId] = useState('');
  const [qty, setQty] = useState('1');
  const kitVariantId = kitId || combos[0]?.variantId;
  const n = Number(qty);
  const valid = Number.isInteger(n) && n > 0;
  const { data: plan, isFetching } = useAssemblyPlan({ warehouseId, kitVariantId, quantity: valid ? n : 0 });
  const assemble = useAssembleKits();
  const short = plan?.components.filter((c) => c.missing > 0) ?? [];
  const toOpen = plan?.components.flatMap((c) => c.open) ?? [];

  return (
    <Card>
      <CardHeader className="flex-row items-center">
        <CardTitle>Armar combos</CardTitle>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose}>Cerrar</Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Se usan primero los sobres sueltos y, si no alcanzan, el sistema abre solo las cajas que falten. Los combos armados quedan en stock y se reservan antes que los sobres cuando entra un pedido.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Depósito" htmlFor="ak-wh">
            <Select id="ak-wh" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label="Combo" htmlFor="ak-kit">
            <Select id="ak-kit" value={kitVariantId ?? ''} onChange={(e) => setKitId(e.target.value)}>
              {combos.map((c) => <option key={c.variantId} value={c.variantId}>{c.name} ({c.presentation})</option>)}
            </Select>
          </Field>
          <Field label="Cantidad a armar" htmlFor="ak-qty">
            <Input id="ak-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
        </div>

        {plan && valid && (
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              Ya armados: {number(plan.ready)} · Se pueden armar hasta {number(plan.max)} con lo que hay{isFetching ? '…' : ''}
            </p>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Sobre</th>
                  <th className="py-1 text-right font-medium">Lleva</th>
                  <th className="py-1 text-right font-medium">De sueltos</th>
                  <th className="py-1 pl-4 font-medium">Cajas que se abren</th>
                </tr>
              </thead>
              <tbody>
                {plan.components.map((c) => (
                  <tr key={c.sku} className={cn('border-t', c.missing > 0 && 'text-destructive')}>
                    <td className="py-1.5">{c.description} <span className="font-mono text-xs text-muted-foreground">{c.sku}</span></td>
                    <td className="py-1.5 text-right tabular-nums">{number(c.needed)}</td>
                    <td className="py-1.5 text-right tabular-nums">{number(c.fromLoose)}</td>
                    <td className="py-1.5 pl-4">
                      {c.open.map((o) => <div key={o.sku}>{number(o.packs)} × {o.description} <span className="font-mono text-xs text-muted-foreground">{o.sku}</span></div>)}
                      {c.moveFrom.map((m) => <div key={m.sku}>Pasa {number(m.units)} de {m.sku}</div>)}
                      {c.missing > 0 && <div className="font-medium">Faltan {number(c.missing)}</div>}
                      {!c.open.length && !c.moveFrom.length && !c.missing && <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!kitVariantId || !valid || !plan || short.length > 0 || isFetching || assemble.isPending}
            onClick={() => assemble.mutate({ warehouseId, kitVariantId: kitVariantId!, quantity: n })}
          >
            {valid ? `Armar ${n}${toOpen.length ? ` y abrir ${toOpen.reduce((s, o) => s + o.packs, 0)} caja${toOpen.reduce((s, o) => s + o.packs, 0) === 1 ? '' : 's'}` : ''}` : 'Armar combos'}
          </Button>
          {short.length > 0 && <p className="text-sm text-destructive">No alcanza aun abriendo cajas: bajá la cantidad o cargá mercadería.</p>}
          {assemble.data && !assemble.isPending && <p className="text-sm text-success">Listo: se armaron {number(assemble.data.quantity)} × {assemble.data.kit}.</p>}
          {assemble.error && <p className="text-sm text-destructive">{assemble.error.message}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
