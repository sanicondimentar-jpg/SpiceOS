import { PERMISSIONS, type PermissionKey } from '@spiceos/contracts';

/** Qué puede hacer una clave de acceso según su alcance. Lo que no está en la lista se rechaza. */
interface Access {
  permissions: PermissionKey[];
  routes: { method: 'GET' | 'POST'; path: RegExp }[];
}

const RECEIPTS: Access = {
  permissions: [],
  routes: [{ method: 'POST', path: /^\/api\/v1\/receipts\/pending$/ }],
};

const INVENTORY: Access = {
  permissions: [PERMISSIONS.inventory.read, PERMISSIONS.inventory.adjust],
  routes: [
    ...RECEIPTS.routes,
    { method: 'GET', path: /^\/api\/v1\/inventory\/(warehouses|stock|stock\/[0-9a-f-]{36}|openable-packs|movements)$/ },
    { method: 'POST', path: /^\/api\/v1\/inventory\/(receipts|adjustments|break-pack)$/ },
  ],
};

const ACCESS = new Map<string, Access>([
  ['receipts', RECEIPTS],
  ['inventory', INVENTORY],
]);

/** Permisos de la clave para esta ruta, o null si su alcance no la incluye. */
export function apiKeyPermissions(scope: string, method: string, url: string): PermissionKey[] | null {
  const path = url.split('?')[0].replace(/\/+$/, '');
  const access = ACCESS.get(scope);
  return access?.routes.some((r) => r.method === method && r.path.test(path)) ? access.permissions : null;
}
