import { maxAssemblable, planAssembly, type AssemblyComponent } from './kit-assembly';

const comp = (sku: string, available: number, packs: [string, number, number][] = [], perKit = 1, shared: [string, number][] = []): AssemblyComponent => ({
  variantId: sku,
  sku,
  perKit,
  available,
  packs: packs.map(([s, avail, perPack]) => ({ variantId: s, sku: s, available: avail, perPack })),
  shared: shared.map(([s, avail]) => ({ variantId: s, sku: s, available: avail, perPack: 1 })),
});

describe('armado de combos', () => {
  it('usa primero los sueltos y abre solo las cajas que faltan', () => {
    const [p] = planAssembly(10, [comp('41-U', 4, [['41', 3, 50]])]);
    expect(p).toMatchObject({ needed: 10, fromLoose: 4, missing: 0 });
    expect(p.open).toEqual([{ variantId: '41', sku: '41', perPack: 50, packs: 1 }]);
  });

  it('no abre cajas si alcanzan los sueltos', () => {
    const [p] = planAssembly(2, [comp('60-U', 30, [['60', 5, 25]], 10)]);
    expect(p).toMatchObject({ needed: 20, fromLoose: 20, open: [], missing: 0 });
  });

  it('abre de la presentación con más cajas y avisa lo que falta', () => {
    const [p] = planAssembly(10, [comp('179-U', 0, [['179', 1, 50], ['3025', 2, 15]], 10)]);
    expect(p.open.map((o) => [o.sku, o.packs])).toEqual([['179', 1], ['3025', 2]]);
    expect(p.missing).toBe(20);
  });

  it('pasa stock de una presentación igual si no hay cajas', () => {
    const [p] = planAssembly(3, [comp('X-U', 1, [], 1, [['Y-U', 5]])]);
    expect(p.moveFrom).toEqual([{ variantId: 'Y-U', sku: 'Y-U', units: 2 }]);
    expect(p.missing).toBe(0);
  });

  it('calcula cuántos combos se pueden armar contando las cajas', () => {
    expect(maxAssemblable([comp('41-U', 4, [['41', 1, 50]]), comp('60-U', 3, [['60', 1, 25]], 10)])).toBe(2);
    expect(maxAssemblable([])).toBe(0);
  });
});
