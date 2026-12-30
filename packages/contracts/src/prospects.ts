import { z } from 'zod';

/** Potenciales clientes (tabla leads). En pantalla: Sin contactar, Contactado, Interesado, Ya compró, Descartado. */
export const PROSPECT_STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'CONVERTED', 'DISCARDED'] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];

const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const createProspectSchema = z.object({
  name: z.string().trim().min(2, 'Poné el nombre del negocio o de la persona').max(160),
  contactName: text(120),
  phone: text(30),
  email: z.string().trim().email('Mail inválido').optional().nullable().or(z.literal('')).transform((v) => (v ? v : null)),
  industry: text(60),
  zone: text(80),
  address: text(200),
  source: z.string().trim().max(30).default('manual'),
  status: z.enum(PROSPECT_STATUSES).default('NEW'),
  notes: text(2000),
  nextContactAt: z.string().date().optional().nullable().or(z.literal('')).transform((v) => (v ? v : null)),
});
export type CreateProspectInput = z.infer<typeof createProspectSchema>;

export const updateProspectSchema = createProspectSchema.partial().extend({
  convertedCustomerId: z.string().uuid().optional().nullable(),
});
export type UpdateProspectInput = z.infer<typeof updateProspectSchema>;

/** Registrar un contacto: queda la fecha, la nota en el historial y, si se elige, el próximo contacto. */
export const prospectContactSchema = z.object({
  note: z.string().trim().max(1000).optional(),
  status: z.enum(['CONTACTED', 'QUALIFIED', 'DISCARDED']).optional(),
  nextContactAt: z.string().date().optional().nullable().or(z.literal('')).transform((v) => (v ? v : null)),
});
export type ProspectContactInput = z.infer<typeof prospectContactSchema>;

export const prospectListQuerySchema = z.object({
  status: z.enum([...PROSPECT_STATUSES, 'OPEN', 'DUE']).optional(), // OPEN: todos menos ya compró y descartados; DUE: toca contactar hoy o antes
  q: z.string().optional(),
  industry: z.string().optional(),
  zone: z.string().optional(),
});
export type ProspectListQuery = z.infer<typeof prospectListQuerySchema>;
