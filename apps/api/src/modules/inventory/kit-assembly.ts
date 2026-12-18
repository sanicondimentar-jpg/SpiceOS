/**
 * Reglas puras para armar combos por adelantado: cada sobre del combo sale primero de los sueltos
 * que hay; si no alcanzan, se abren cajas del mismo sobre (la presentación con más cajas en stock) y,
 * si comparte stock con otra presentación, se pasa de esa. Lo que igual falta frena el armado.
 */
import { pickPacks, type PackSource } from './pack-sources';

export interface AssemblyComponent {
  variantId: string;
  sku: string;
  /** Sobres de este tipo por combo. */
  perKit: number;
  /** Sueltos disponibles (existente − reservado, solo lotes vendibles). */
  available: number;
  /** Cajas de las que puede salir este suelto. */
  packs: PackSource[];
  /** Presentaciones que comparten stock con esta (se pasan 1 a 1). */
  shared: PackSource[];
}

export interface ComponentPlan {
  variantId: string;
  sku: string;
  /** Sobres que lleva el armado. */
  needed: number;
  /** Cuántos salen de los sueltos que ya había. */
  fromLoose: number;
  /** Cajas a abrir. */
  open: { variantId: string; sku: string; perPack: number; packs: number }[];
  /** Pases desde presentaciones que comparten stock. */
  moveFrom: { variantId: string; sku: string; units: number }[];
  /** Lo que falta aun abriendo todo (0 si alcanza). */
  missing: number;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Qué hacer con cada sobre para armar `quantity` combos. */
export function planAssembly(quantity: number, components: AssemblyComponent[]): ComponentPlan[] {
  return components.map((c) => {
    const needed = r3(quantity * c.perKit);
    const loose = Math.max(c.available, 0);
    const fromLoose = Math.min(loose, needed);
    let short = r3(needed - fromLoose);
    const open = short > 0 ? pickPacks(short, c.packs) : [];
    short = r3(short - open.reduce((s, p) => s + p.packs * p.perPack, 0));
    const moves = short > 0 ? pickPacks(Math.ceil(short - 1e-9), c.shared) : [];
    short = r3(short - moves.reduce((s, p) => s + p.packs, 0));
    return {
      variantId: c.variantId,
      sku: c.sku,
      needed,
      fromLoose,
      open,
      moveFrom: moves.map((m) => ({ variantId: m.variantId, sku: m.sku, units: m.packs })),
      missing: Math.max(short, 0),
    };
  });
}

/** Cuántos combos se pueden armar con lo que hay, contando las cajas que se pueden abrir. */
export function maxAssemblable(components: AssemblyComponent[]): number {
  if (!components.length) return 0;
  return Math.max(
    0,
    Math.min(
      ...components.map((c) => {
        const total =
          Math.max(c.available, 0) +
          c.packs.reduce((s, p) => s + Math.floor(Math.max(p.available, 0)) * p.perPack, 0) +
          c.shared.reduce((s, p) => s + Math.max(p.available, 0), 0);
        return Math.floor(total / c.perKit + 1e-9);
      }),
    ),
  );
}
