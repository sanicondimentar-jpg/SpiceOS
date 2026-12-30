'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateProspectInput, ProspectContactInput, ProspectStatus, UpdateProspectInput } from '@spiceos/contracts';
import { api } from './api';

export type { ProspectStatus };
export type ProspectFilter = ProspectStatus | 'OPEN' | 'DUE' | '';

export const PROSPECT_STATUS_LABEL: Record<ProspectStatus, string> = {
  NEW: 'Sin contactar',
  CONTACTED: 'Contactado',
  QUALIFIED: 'Interesado',
  CONVERTED: 'Ya compró',
  DISCARDED: 'Descartado',
};

export const PROSPECT_STATUS_TONE: Record<ProspectStatus, 'neutral' | 'good' | 'warn' | 'bad' | 'brand'> = {
  NEW: 'neutral',
  CONTACTED: 'brand',
  QUALIFIED: 'warn',
  CONVERTED: 'good',
  DISCARDED: 'bad',
};

/** Rubros sugeridos (los de la web más los de la ficha de clientes); se puede escribir otro. */
export const PROSPECT_INDUSTRIES = [
  'Rotisería', 'Pizzería', 'Catering', 'Pastelería', 'Panadería', 'Restaurante', 'Parrilla', 'Bar', 'Almacén', 'Dietética', 'Verdulería', 'Carnicería', 'Distribuidor', 'Fábrica de alimentos', 'Particular',
];

export const PROSPECT_SOURCE_LABEL: Record<string, string> = {
  whatsapp: 'Escribió por WhatsApp',
  manual: 'Cargado a mano',
  referido: 'Referido',
  visita: 'Visita / recorrida',
  redes: 'Redes sociales',
  feria: 'Feria',
  web: 'Web',
};

export const CONTACT_TYPES = [
  { key: 'CALL', label: 'Llamada' },
  { key: 'WHATSAPP', label: 'WhatsApp' },
  { key: 'VISIT', label: 'Visita' },
  { key: 'SAMPLE_SENT', label: 'Muestra' },
  { key: 'NOTE', label: 'Nota' },
] as const;
export type ContactType = (typeof CONTACT_TYPES)[number]['key'];

export interface Prospect {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  industry: string | null;
  zone: string | null;
  address: string | null;
  source: string;
  status: ProspectStatus;
  storedStatus: ProspectStatus;
  notes: string | null;
  nextContactAt: string | null;
  lastContactAt: string | null;
  createdAt: string;
  customer: { id: string; name: string; orders: number } | null;
  chat: { id: string; lastMessageAt: string | null } | null;
}

export interface ProspectDetail extends Prospect {
  history: { id: string; type: string; subject: string; body: string | null; occurredAt: string; user: string | null }[];
}

export interface ProspectList {
  today: string;
  counts: Record<ProspectStatus | 'DUE' | 'ALL', number>;
  industries: string[];
  zones: string[];
  items: Prospect[];
}

export const useProspects = (f: { status: ProspectFilter; q: string; industry: string; zone: string }) =>
  useQuery({
    queryKey: ['prospects', f],
    queryFn: () =>
      api<ProspectList>(
        `/sales/prospects?${new URLSearchParams({
          ...(f.status && { status: f.status }),
          ...(f.q.trim() && { q: f.q.trim() }),
          ...(f.industry && { industry: f.industry }),
          ...(f.zone && { zone: f.zone }),
        })}`,
      ),
  });

export const useProspect = (id: string | null) =>
  useQuery({ queryKey: ['prospects', 'one', id], queryFn: () => api<ProspectDetail>(`/sales/prospects/${id}`), enabled: !!id });

function useProspectMutation<I, O>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['prospects'] });
      void qc.invalidateQueries({ queryKey: ['automation', 'alerts'] });
    },
  });
}

export const useCreateProspect = () =>
  useProspectMutation((input: CreateProspectInput) => api<{ id: string }>('/sales/prospects', { method: 'POST', body: JSON.stringify(input) }));

export const useUpdateProspect = () =>
  useProspectMutation(({ id, ...input }: UpdateProspectInput & { id: string }) =>
    api<{ id: string }>(`/sales/prospects/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  );

export const useLogProspectContact = () =>
  useProspectMutation(({ id, ...input }: ProspectContactInput & { id: string; type: ContactType }) =>
    api<{ id: string }>(`/sales/prospects/${id}/contacts`, { method: 'POST', body: JSON.stringify(input) }),
  );

/** Fecha YYYY-MM-DD → "lun 5/1" (sin correr el día por la zona horaria). */
export function shortDay(d: string) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'numeric' });
}

/** Fecha local + n días en YYYY-MM-DD, para los atajos de próximo contacto. */
export function plusDays(n: number, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Link de WhatsApp para escribirle desde el celular (fuera de la bandeja). */
export const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`;
