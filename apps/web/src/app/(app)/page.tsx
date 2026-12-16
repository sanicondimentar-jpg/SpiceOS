'use client';

import Link from 'next/link';
import { AlertTriangle, Boxes, TrendingUp, Users, Wallet } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { money, number } from '@/lib/utils';
import { OrderBoard } from '@/components/orders/order-board';
import { PendingTasks } from '@/components/tasks/pending-tasks';
import { useExecutiveKpis, useMe, useRevenueByMonth, type ExecutiveKpis } from '@/lib/hooks';

export default function DashboardPage() {
  const { data: me } = useMe();
  const { data: k, isLoading } = useExecutiveKpis();
  const { data: months } = useRevenueByMonth();
  const canSeeOrders = !!me?.permissions.includes('orders.order.read');

  const delta = k && k.revenue_prev_mtd > 0 ? ((k.revenue_mtd - k.revenue_prev_mtd) / k.revenue_prev_mtd) * 100 : null;
  const max = Math.max(1, ...(months ?? []).map((m) => m.revenue));

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Hola{me ? `, ${me.user.fullName.split(' ')[0]}` : ''}</h1>
        <p className="text-sm text-muted-foreground">Así viene el mes. Abrí el copiloto con ⌘K para preguntar cualquier cosa.</p>
      </div>

      <PendingTasks userId={me?.user.id} />

      {canSeeOrders && <OrderBoard canWrite={!!me?.permissions.includes('orders.order.write')} />}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi loading={isLoading} icon={TrendingUp} title="Facturación del mes" value={money(k?.revenue_mtd)}
          note={delta === null ? 'sin mes anterior' : `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}% vs. mismo período`} tone={delta !== null && delta < 0 ? 'bad' : 'good'} />
        <Kpi loading={isLoading} icon={TrendingUp} title="Margen bruto del mes" value={money(k?.margin_mtd)}
          note={marginNote(k)} tone={k && k.no_cost_lines_mtd > 0 ? 'warn' : undefined} />
        <Kpi loading={isLoading} icon={Wallet} title="Deuda vencida" value={money(k?.overdue_total)} note="cuentas corrientes" tone={k && k.overdue_total > 0 ? 'bad' : undefined} />
        <Kpi loading={isLoading} icon={Users} title="Clientes activos (90 días)" value={number(k?.active_customers_90d)}
          note={`${number(k?.inactive_customers_60d)} sin comprar hace +60 días`} tone={k && k.inactive_customers_60d > 0 ? 'warn' : undefined} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Facturación por mes</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex h-48 items-end gap-2" role="img" aria-label="Facturación de los últimos 12 meses">
              {(months ?? []).map((m) => (
                <div key={m.month} className="flex flex-1 flex-col items-center gap-1">
                  <div className="w-full rounded-t bg-primary/80" style={{ height: `${(m.revenue / max) * 100}%` }} title={`${m.month}: ${money(m.revenue)}`} />
                  <span className="text-[10px] text-muted-foreground">{m.month.slice(5)}</span>
                </div>
              ))}
              {!months?.length && <p className="m-auto text-sm text-muted-foreground">Todavía no hay ventas registradas.</p>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Alertas</CardTitle>
            <Link href="/automation" className="text-xs text-primary hover:underline">Ver avisos</Link>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Alert icon={Boxes} text={`${number(k?.stock_alerts)} productos bajo punto de pedido`} active={!!k?.stock_alerts} />
            <Alert icon={AlertTriangle} text={`${number(k?.expiring_lots_30d)} lotes vencen en 30 días`} active={!!k?.expiring_lots_30d} />
            <Alert icon={Users} text={`${number(k?.inactive_customers_60d)} clientes para reactivar`} active={!!k?.inactive_customers_60d} />
            <Alert icon={TrendingUp} text={`Embudo ponderado: ${money(k?.open_pipeline_weighted)}`} active={false} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * Margen sobre ventas (como lo mide SpiceOS) y sobre costo (el recargo que usa la planilla de precios),
 * más un aviso si hay líneas vendidas sin costo cargado.
 */
function marginNote(k: ExecutiveKpis | undefined): string {
  if (!k || k.revenue_mtd <= 0) return '—';
  const cost = k.revenue_mtd - k.margin_mtd;
  const parts = [`${((k.margin_mtd / k.revenue_mtd) * 100).toFixed(1)}% sobre ventas`];
  if (cost > 0) parts.push(`${((k.margin_mtd / cost) * 100).toFixed(1)}% sobre costo`);
  if (k.no_cost_lines_mtd > 0) parts.push(`${k.no_cost_lines_mtd} ${k.no_cost_lines_mtd === 1 ? 'línea' : 'líneas'} sin costo`);
  return parts.join(' · ');
}

function Kpi(props: { loading: boolean; icon: React.ElementType; title: string; value: string; note: string; tone?: 'good' | 'bad' | 'warn' }) {
  const Icon = props.icon;
  const tone = { good: 'text-success', bad: 'text-destructive', warn: 'text-warning' }[props.tone ?? 'good'];
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>{props.title}</CardTitle>
        <Icon className="h-4 w-4 text-muted-foreground" />
      </CardHeader>
      <CardContent>
        {props.loading ? <Skeleton className="h-7 w-32" /> : <div className="text-2xl font-semibold tabular-nums">{props.value}</div>}
        <p className={`mt-1 text-xs ${props.tone ? tone : 'text-muted-foreground'}`}>{props.note}</p>
      </CardContent>
    </Card>
  );
}

function Alert({ icon: Icon, text, active }: { icon: React.ElementType; text: string; active: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <Icon className={`h-4 w-4 ${active ? 'text-warning' : 'text-muted-foreground'}`} />
      <span className={active ? '' : 'text-muted-foreground'}>{text}</span>
    </div>
  );
}
