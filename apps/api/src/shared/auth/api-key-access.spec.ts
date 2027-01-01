import { apiKeyPermissions } from './api-key-access';

const ID = '3f0c1d52-6c1e-4f0e-9b0a-0c8f6d1f2a11';
const INVENTORY_ROUTES: [string, string][] = [
  ['GET', '/api/v1/inventory/warehouses'],
  ['GET', '/api/v1/inventory/stock?q=pimenton&onlyLow=true'],
  ['GET', `/api/v1/inventory/stock/${ID}`],
  ['GET', '/api/v1/inventory/openable-packs'],
  ['GET', '/api/v1/inventory/movements'],
  ['POST', '/api/v1/inventory/receipts'],
  ['POST', '/api/v1/inventory/adjustments'],
  ['POST', '/api/v1/inventory/break-pack/'],
];

describe('alcance de las claves de acceso', () => {
  it('las dos pueden dejar remitos por confirmar', () => {
    expect(apiKeyPermissions('receipts', 'POST', '/api/v1/receipts/pending')).toEqual([]);
    expect(apiKeyPermissions('inventory', 'POST', '/api/v1/receipts/pending')).not.toBeNull();
  });

  it.each(INVENTORY_ROUTES)('%s %s: solo con alcance de inventario', (method, url) => {
    expect(apiKeyPermissions('inventory', method, url)).toEqual(['inventory.stock.read', 'inventory.stock.adjust']);
    expect(apiKeyPermissions('receipts', method, url)).toBeNull();
  });

  it.each([
    ['GET', '/api/v1/customers'],
    ['GET', '/api/v1/settings/api-keys'],
    ['POST', `/api/v1/settings/api-keys/${ID}/scope`],
    ['POST', `/api/v1/receipts/pending/${ID}/confirm`],
    ['POST', '/api/v1/inventory/kit-assembly'],
    ['DELETE', '/api/v1/inventory/stock'],
    ['GET', '/api/v1/inventory/stock/../../customers'],
  ])('%s %s: con ninguna', (method, url) => {
    expect(apiKeyPermissions('inventory', method, url)).toBeNull();
    expect(apiKeyPermissions('receipts', method, url)).toBeNull();
  });

  it('un alcance desconocido no puede nada', () => {
    expect(apiKeyPermissions('otro', 'POST', '/api/v1/receipts/pending')).toBeNull();
  });
});
