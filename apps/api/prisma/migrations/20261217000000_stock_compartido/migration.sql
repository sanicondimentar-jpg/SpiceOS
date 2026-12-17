-- Presentaciones que comparten stock: misma mercadería con distinto nombre comercial.
-- Si a un pedido le falta una, se pasa stock de las otras del mismo grupo.
ALTER TABLE "product_variants" ADD COLUMN "stock_group" TEXT;
CREATE INDEX "product_variants_tenant_id_stock_group_idx" ON "product_variants"("tenant_id", "stock_group");

-- Nacho, 17/12/2026: el pimentón a granel Flor Selecto y Seleccionado hoy es el mismo.
-- Bolsas de 1 kg (181 / 245), 500 g (189 / 250) y 250 g (190 / 252). Solo donde existen las dos.
CREATE TEMP TABLE "_stock_group_def" ("grp" TEXT, "a" TEXT, "b" TEXT);
INSERT INTO "_stock_group_def" VALUES
  ('PIMENTON-GRANEL-1KG', '181', '245'),
  ('PIMENTON-GRANEL-500G', '189', '250'),
  ('PIMENTON-GRANEL-250G', '190', '252');

UPDATE "product_variants" v
SET "stock_group" = d."grp"
FROM "_stock_group_def" d
WHERE v."sku" IN (d."a", d."b")
  AND EXISTS (SELECT 1 FROM "product_variants" x WHERE x."tenant_id" = v."tenant_id" AND x."sku" = d."a")
  AND EXISTS (SELECT 1 FROM "product_variants" x WHERE x."tenant_id" = v."tenant_id" AND x."sku" = d."b");

DROP TABLE "_stock_group_def";
