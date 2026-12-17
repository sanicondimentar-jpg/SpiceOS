import PdfPrinter from 'pdfmake';
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces';
import { BRAND_LOGO_RATIO, BRAND_LOGO_SVG } from './brand-logo';

/**
 * Lista de precios en PDF con la identidad del Manual de Marca de Sabor a Casa (edición 02, dic 2026):
 * logo principal sobre blanco, papel crema, bordó y dorado, DM Serif Display, Work Sans y Montserrat.
 * Funciones puras: reciben las filas ya leídas de la base y devuelven la definición de pdfmake.
 * Nunca reciben costos ni márgenes.
 */

export const BRAND = {
  name: 'Sabor a Casa',
  whatsapp: '+54 9 11 7058-0234',
  email: 'sanicondimentar@gmail.com',
  web: 'www.saboracasa.com.ar',
  conditions: ['Forma de pago: a convenir', 'Zona de cobertura: GBA Norte y alrededores', 'Pedido mínimo $50.000', 'Precios sujetos a cambio sin previo aviso'],
};

/** Paleta del manual de marca (dic 2026). Los colores viejos (#58070b, #c69850) ya no se usan. */
const COLORS = {
  bordo: '#711518', // Bordó Hogar
  gold: '#B98C54', // Dorado Hoja
  cream: '#F4ECDD', // Papel Crema
  white: '#FFFFFF',
  text: '#2B201D', // Negro Tostado
  muted: '#6E5F55',
  border: '#E2D5BE',
};

export interface PriceRow {
  sku: string;
  product: string;
  /** Nombre de la presentación tal como está en SpiceOS: "Bolsa 1 kg", "Caja 25 sobres × 25 g", "Sobre suelto 25 g (caja de 50)". */
  variant: string;
  netWeightKg: number | null;
  price: number;
}

export interface PdfLine {
  sku: string;
  product: string;
  presentation: string;
  unitsPerBox: number | null;
  boxPrice: number | null;
  unitPrice: number;
  sortWeight: number;
  fromBox?: number | null;
}

export interface PdfSection {
  title: string;
  lines: PdfLine[];
}

type Parsed =
  | { kind: 'bulk'; presentation: string }
  | { kind: 'box'; units: number; container: string; presentation: string }
  | { kind: 'loose'; presentation: string; fromBox: number | null }
  | { kind: 'other'; presentation: string };

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "sobres" → "sobre", "cartones" → "cartón", "paquetes" → "paquete", "frascos" → "frasco". */
export function singular(container: string): string {
  const c = container.toLowerCase();
  if (c.endsWith('ones')) return `${c.slice(0, -4)}ón`;
  if (c.endsWith('s')) return c.slice(0, -1);
  return c;
}

export function parseVariant(name: string): Parsed {
  const n = name.trim();
  let m = /^bolsa\s+(.+)$/i.exec(n);
  if (m) return { kind: 'bulk', presentation: `Bolsa ${m[1]}` };
  m = /^caja\s+(\d+)\s+(\S+)\s*[×x]\s*(.+)$/i.exec(n);
  if (m) {
    const units = Number(m[1]);
    return { kind: 'box', units, container: m[2].toLowerCase(), presentation: `${capitalize(singular(m[2]))} ${m[3]}` };
  }
  m = /^(\S+)\s+suelt[oa]\s+(.+?)(?:\s*\(caja de (\d+)\))?$/i.exec(n);
  if (m) return { kind: 'loose', presentation: `${capitalize(m[1].toLowerCase())} ${m[2]}`, fromBox: m[3] ? Number(m[3]) : null };
  return { kind: 'other', presentation: n };
}

const byName = (a: PdfLine, b: PdfLine) =>
  a.product.localeCompare(b.product, 'es', { sensitivity: 'base' }) || a.sortWeight - b.sortWeight || a.sku.localeCompare(b.sku);

/**
 * Secciones en el orden pedido: granel; cajas de la que trae menos unidades a la que trae más;
 * otras presentaciones mayoristas; y al final los sueltos de la lista minorista. Alfabético dentro de cada una.
 */
export function buildSections(wholesale: PriceRow[], retail: PriceRow[]): PdfSection[] {
  const bulk: PdfLine[] = [];
  const boxes = new Map<number, { containers: Set<string>; lines: PdfLine[] }>();
  const other: PdfLine[] = [];
  const loose: PdfLine[] = [];
  const base = (r: PriceRow) => ({ sku: r.sku, product: r.product, sortWeight: r.netWeightKg ?? 0 });

  for (const r of wholesale) {
    const p = parseVariant(r.variant);
    if (p.kind === 'bulk') bulk.push({ ...base(r), presentation: p.presentation, unitsPerBox: null, boxPrice: null, unitPrice: r.price });
    else if (p.kind === 'box') {
      const group = boxes.get(p.units) ?? { containers: new Set<string>(), lines: [] };
      group.containers.add(p.container);
      group.lines.push({
        ...base(r),
        sortWeight: (r.netWeightKg ?? 0) / p.units,
        presentation: p.presentation,
        unitsPerBox: p.units,
        boxPrice: r.price,
        unitPrice: r.price / p.units,
      });
      boxes.set(p.units, group);
    } else other.push({ ...base(r), presentation: p.presentation, unitsPerBox: null, boxPrice: r.price, unitPrice: r.price });
  }
  for (const r of retail) {
    const p = parseVariant(r.variant);
    if (p.kind !== 'loose') continue; // De la lista minorista solo van los sueltos.
    loose.push({ ...base(r), sortWeight: (r.netWeightKg ?? 0) * 1000 + (p.fromBox ?? 0) / 1000, presentation: p.presentation, unitsPerBox: null, boxPrice: null, unitPrice: r.price, fromBox: p.fromBox });
  }
  // Un mismo suelto puede salir de cajas distintas (por ejemplo de la de 25 y de la de 50): si tiene el mismo
  // precio va una sola vez; si los precios difieren, se distingue por la caja.
  const key = (l: PdfLine) => `${l.product}|${l.presentation}`;
  const seen = new Map<string, PdfLine[]>();
  for (const l of loose) seen.set(key(l), [...(seen.get(key(l)) ?? []), l]);
  loose.length = 0;
  for (const group of seen.values()) {
    const prices = new Set(group.map((l) => l.unitPrice));
    if (prices.size === 1) loose.push(group[0]);
    else for (const l of group) loose.push({ ...l, presentation: l.fromBox ? `${l.presentation} (de caja x${l.fromBox})` : l.presentation });
  }

  const sections: PdfSection[] = [];
  if (bulk.length) sections.push({ title: 'Granel', lines: bulk.sort(byName) });
  for (const [units, g] of [...boxes].sort(([a], [b]) => a - b)) {
    const what = g.containers.size === 1 ? [...g.containers][0] : 'unidades';
    sections.push({ title: `Cajas de ${units} ${what}`, lines: g.lines.sort(byName) });
  }
  if (other.length) sections.push({ title: 'Otras presentaciones', lines: other.sort(byName) });
  if (loose.length) sections.push({ title: 'Sueltos (precio por unidad)', lines: loose.sort(byName) });
  return sections;
}

const ars = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0, minimumFractionDigits: 0 });
export const money = (n: number) => ars.format(Math.round(n)).replace(/ /g, ' ');

export function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' }).format(date);
}

/** Fecha AAAA-MM-DD en hora argentina, para el nombre del archivo. */
export function isoDateAr(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(date);
}

const chunk = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

const PAGE_WIDTH = 595.28; // A4 en puntos
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 36;
const HEADER_HEIGHT = 104;
const LOGO_WIDTH = 150; // El manual pide al menos 30 mm (85 pt).

/** Rótulos del manual: Montserrat en mayúsculas y espaciada. */
const label = (text: string, extra: Record<string, unknown> = {}): Content => ({ text: text.toUpperCase(), font: 'Montserrat', bold: true, characterSpacing: 1.2, ...extra }) as Content;

export function buildPriceListDoc(sections: PdfSection[], date: Date): TDocumentDefinitions {
  const content: Content[] = [];
  // pdfmake modifica las celdas al dibujarlas: cada tabla necesita su propia fila de títulos.
  const headerRow = (): TableCell[] =>
    ['Código', 'Producto', 'Presentación', 'Unid./caja', 'Precio caja', 'Precio unid.'].map(
      (t, i) => label(t, { fontSize: 6.3, color: COLORS.cream, characterSpacing: 0.8, alignment: i >= 3 ? 'right' : 'left' }) as TableCell,
    );

  for (const s of sections) {
    content.push({
      stack: [
        { text: s.title, style: 'section' },
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 48, y2: 0, lineWidth: 1.5, lineColor: COLORS.gold }], margin: [0, 3, 0, 7] },
      ],
      unbreakable: true,
      margin: [0, 14, 0, 0],
    });
    content.push({
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: [42, '*', 104, 52, 62, 62],
        body: [
          headerRow(),
          ...s.lines.map((l): TableCell[] => [
            { text: l.sku, color: COLORS.muted, fontSize: 7.8 },
            { text: l.product, bold: true },
            l.presentation,
            { text: l.unitsPerBox ? String(l.unitsPerBox) : '', alignment: 'right' },
            // Precios en Work Sans 500, como pide el manual.
            { text: l.boxPrice !== null ? money(l.boxPrice) : '', alignment: 'right', font: 'WorkSansMedium' },
            { text: money(l.unitPrice), alignment: 'right', font: 'WorkSansMedium', bold: l.boxPrice === null },
          ]),
        ],
      },
      layout: {
        fillColor: (row: number) => (row === 0 ? COLORS.bordo : row % 2 === 0 ? COLORS.cream : COLORS.white),
        hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === 1 || i === node.table.body.length ? 0 : 0.4),
        vLineWidth: () => 0,
        hLineColor: () => COLORS.border,
        paddingTop: (i: number) => (i === 0 ? 5 : 3.6),
        paddingBottom: (i: number) => (i === 0 ? 5 : 3.6),
        paddingLeft: () => 6,
        paddingRight: () => 6,
      },
    });
  }

  const logoHeight = LOGO_WIDTH * BRAND_LOGO_RATIO;
  return {
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [MARGIN_X, HEADER_HEIGHT + 8, MARGIN_X, 72],
    info: { title: `Lista de precios mayorista - ${BRAND.name}`, author: BRAND.name, subject: `Precios vigentes al ${formatDate(date)}` },
    defaultStyle: { font: 'WorkSans', fontSize: 8.4, color: COLORS.text, lineHeight: 1.05 },
    styles: {
      section: { font: 'DMSerifDisplay', fontSize: 15, color: COLORS.bordo },
    },
    // Página en papel crema; la franja del logo en blanco, porque el logo a color vive sobre blanco.
    background: () => ({
      canvas: [
        { type: 'rect', x: 0, y: 0, w: PAGE_WIDTH, h: PAGE_HEIGHT, color: COLORS.cream },
        { type: 'rect', x: 0, y: 0, w: PAGE_WIDTH, h: HEADER_HEIGHT, color: COLORS.white },
      ],
    }),
    header: () => ({
      stack: [
        { svg: BRAND_LOGO_SVG, width: LOGO_WIDTH, height: logoHeight, absolutePosition: { x: MARGIN_X - 6, y: (HEADER_HEIGHT - logoHeight) / 2 } },
        {
          absolutePosition: { x: PAGE_WIDTH - MARGIN_X - 260, y: 30 },
          layout: 'noBorders',
          table: {
            widths: [260],
            body: [
              [
                {
                  stack: [
                    { text: 'Lista de precios mayorista', font: 'DMSerifDisplay', fontSize: 21, color: COLORS.bordo, alignment: 'right' },
                    label(`Precios sin IVA  ·  Vigentes al ${formatDate(date)}`, { fontSize: 7, color: COLORS.text, alignment: 'right', margin: [0, 5, 0, 0] }),
                  ],
                },
              ],
            ],
          },
        },
        {
          canvas: [{ type: 'line', x1: MARGIN_X, y1: HEADER_HEIGHT - 1, x2: PAGE_WIDTH - MARGIN_X, y2: HEADER_HEIGHT - 1, lineWidth: 0.8, lineColor: COLORS.gold }],
          absolutePosition: { x: 0, y: 0 },
        },
      ],
    }),
    footer: (currentPage: number, pageCount: number) => ({
      margin: [MARGIN_X, 12, MARGIN_X, 0],
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: PAGE_WIDTH - MARGIN_X * 2, y2: 0, lineWidth: 0.8, lineColor: COLORS.gold }] },
        {
          margin: [0, 7, 0, 0],
          columns: [
            {
              width: '*',
              stack: [
                // De a dos condiciones por renglón, para que no se corten.
                ...chunk(BRAND.conditions, 2).map((line, i) => ({ text: line.join('  ·  '), fontSize: 7, color: COLORS.text, margin: [0, i ? 2 : 0, 0, 0] as [number, number, number, number] })),
                { text: [`WhatsApp ${BRAND.whatsapp}`, BRAND.email, BRAND.web].join('  ·  '), fontSize: 7.2, bold: true, color: COLORS.bordo, margin: [0, 4, 0, 0] },
              ],
            },
            { width: 70, text: `Página ${currentPage} de ${pageCount}`, fontSize: 7, color: COLORS.muted, alignment: 'right', margin: [0, 6, 0, 0] },
          ],
        },
      ],
    }),
    content,
  };
}

/** Archivo de @fontsource (dependencias del API): viajan en node_modules, no hace falta instalar nada en el servidor. */
const fontsource = (pkg: string, file: string) => require.resolve(`@fontsource/${pkg}/files/${file}`);

/**
 * Fuentes estándar de PDF (las usan las facturas) y las del manual de marca para la lista de precios:
 * DM Serif Display (títulos, un solo peso), Work Sans 400/600 (textos), Work Sans 500 (precios) y Montserrat 600 (rótulos).
 */
export const PDF_FONTS = {
  Helvetica: { normal: 'Helvetica', bold: 'Helvetica-Bold', italics: 'Helvetica-Oblique', bolditalics: 'Helvetica-BoldOblique' },
  Times: { normal: 'Times-Roman', bold: 'Times-Bold', italics: 'Times-Italic', bolditalics: 'Times-BoldItalic' },
  DMSerifDisplay: {
    normal: fontsource('dm-serif-display', 'dm-serif-display-latin-400-normal.woff'),
    bold: fontsource('dm-serif-display', 'dm-serif-display-latin-400-normal.woff'),
    italics: fontsource('dm-serif-display', 'dm-serif-display-latin-400-italic.woff'),
    bolditalics: fontsource('dm-serif-display', 'dm-serif-display-latin-400-italic.woff'),
  },
  WorkSans: {
    normal: fontsource('work-sans', 'work-sans-latin-400-normal.woff'),
    bold: fontsource('work-sans', 'work-sans-latin-600-normal.woff'),
    italics: fontsource('work-sans', 'work-sans-latin-400-italic.woff'),
    bolditalics: fontsource('work-sans', 'work-sans-latin-600-italic.woff'),
  },
  WorkSansMedium: {
    normal: fontsource('work-sans', 'work-sans-latin-500-normal.woff'),
    bold: fontsource('work-sans', 'work-sans-latin-600-normal.woff'),
    italics: fontsource('work-sans', 'work-sans-latin-500-italic.woff'),
    bolditalics: fontsource('work-sans', 'work-sans-latin-600-italic.woff'),
  },
  Montserrat: {
    normal: fontsource('montserrat', 'montserrat-latin-500-normal.woff'),
    bold: fontsource('montserrat', 'montserrat-latin-600-normal.woff'),
    italics: fontsource('montserrat', 'montserrat-latin-500-italic.woff'),
    bolditalics: fontsource('montserrat', 'montserrat-latin-600-italic.woff'),
  },
};

export function renderPdf(doc: TDocumentDefinitions): Promise<Buffer> {
  const printer = new PdfPrinter(PDF_FONTS);
  const pdf = printer.createPdfKitDocument(doc);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.end();
  });
}
