-- Pedido de Nacho (29/12/2026): el recordatorio de deuda al cliente ya no sale solo al vencer.
-- Queda esperando (AWAITING_APPROVAL) hasta que lo autorice alguien con el permiso
-- receivables.notice.authorize (hoy, los dueños: Nacho y Francisco). Se guarda quién decidió.
ALTER TABLE "collection_notices" ADD COLUMN "decided_by" TEXT;
