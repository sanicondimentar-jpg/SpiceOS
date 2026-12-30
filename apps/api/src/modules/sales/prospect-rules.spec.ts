import { compareProspects, effectiveStatus, isDue, matchesQuery, todayAr, type ProspectView } from './prospect-rules';

const base: ProspectView = {
  name: 'Rotisería La Esquina', contactName: 'Marta', phone: '+5491155554444', industry: 'Rotisería', zone: 'San Isidro',
  notes: null, status: 'NEW', nextContactAt: null, createdAt: new Date('2026-12-01T12:00:00Z'),
};

describe('potenciales clientes', () => {
  it('pasa a "Ya compró" si el número es de un cliente con pedidos', () => {
    expect(effectiveStatus('QUALIFIED', 2)).toBe('CONVERTED');
    expect(effectiveStatus('NEW', 0)).toBe('NEW');
    expect(effectiveStatus('NEW', null)).toBe('NEW');
    expect(effectiveStatus('DISCARDED', 3)).toBe('DISCARDED');
  });

  it('toca contactar si el próximo contacto es hoy o ya pasó y sigue abierto', () => {
    expect(isDue({ status: 'CONTACTED', nextContactAt: '2026-12-29' }, '2026-12-29')).toBe(true);
    expect(isDue({ status: 'QUALIFIED', nextContactAt: '2026-12-20' }, '2026-12-29')).toBe(true);
    expect(isDue({ status: 'QUALIFIED', nextContactAt: '2026-12-30' }, '2026-12-29')).toBe(false);
    expect(isDue({ status: 'CONVERTED', nextContactAt: '2026-12-20' }, '2026-12-29')).toBe(false);
    expect(isDue({ status: 'NEW', nextContactAt: null }, '2026-12-29')).toBe(false);
  });

  it('busca sin acentos, por teléfono y filtra por rubro, zona y estado', () => {
    const t = '2026-12-29';
    expect(matchesQuery(base, { q: 'rotiseria' }, t)).toBe(true);
    expect(matchesQuery(base, { q: '5555-4444' }, t)).toBe(true);
    expect(matchesQuery(base, { q: 'pizzeria' }, t)).toBe(false);
    expect(matchesQuery(base, { industry: 'rotisería' }, t)).toBe(true);
    expect(matchesQuery(base, { zone: 'Tigre' }, t)).toBe(false);
    expect(matchesQuery(base, { status: 'OPEN' }, t)).toBe(true);
    expect(matchesQuery({ ...base, status: 'CONVERTED' }, { status: 'OPEN' }, t)).toBe(false);
    expect(matchesQuery(base, { status: 'DUE' }, t)).toBe(false);
  });

  it('ordena primero lo que toca contactar, después interesados', () => {
    const t = '2026-12-29';
    const list: ProspectView[] = [
      { ...base, name: 'nuevo' },
      { ...base, name: 'interesado', status: 'QUALIFIED', nextContactAt: '2027-01-05' },
      { ...base, name: 'atrasado', status: 'CONTACTED', nextContactAt: '2026-12-20' },
      { ...base, name: 'hoy', status: 'NEW', nextContactAt: '2026-12-29' },
    ];
    expect(list.sort((a, b) => compareProspects(a, b, t)).map((p) => p.name)).toEqual(['atrasado', 'hoy', 'interesado', 'nuevo']);
  });

  it('hoy es la fecha de Argentina', () => {
    expect(todayAr(new Date('2026-12-30T02:00:00Z'))).toBe('2026-12-29');
    expect(todayAr(new Date('2026-12-30T04:00:00Z'))).toBe('2026-12-30');
  });
});
