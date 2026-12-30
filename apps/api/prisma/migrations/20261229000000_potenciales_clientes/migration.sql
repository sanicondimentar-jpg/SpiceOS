-- Potenciales clientes (pedido de Nacho, 29/12/2026): la tabla leads ya existía (los números
-- desconocidos de WhatsApp se guardan ahí). Se suman los datos para hacer el seguimiento:
-- persona de contacto, rubro, zona, dirección, próximo contacto y último contacto.
ALTER TABLE "leads"
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "industry" TEXT,
  ADD COLUMN "zone" TEXT,
  ADD COLUMN "address" TEXT,
  ADD COLUMN "next_contact_at" DATE,
  ADD COLUMN "last_contact_at" TIMESTAMPTZ,
  ADD COLUMN "created_by" UUID;

CREATE INDEX "leads_tenant_id_next_contact_at_idx" ON "leads"("tenant_id", "next_contact_at");
