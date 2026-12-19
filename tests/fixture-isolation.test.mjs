import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixtures.mjs';

test('isolated test databases retain migrations and foreign keys but never share business writes or schema changes',t=>{
 const first=fixture().sqlite;
 t.after(()=>first.close());
 const schema=db=>db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all();
 const initial=schema(first);
 first.exec("DROP TRIGGER promotion_stock_insert; UPDATE inventory_balances SET qty=345");
 const second=fixture({catalogPrices:false}).sqlite;
 t.after(()=>second.close());
 assert.deepEqual(schema(second),initial);
 assert.equal(second.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
 assert.equal(second.prepare('SELECT COUNT(*) n FROM inventory_balances WHERE qty=345').get().n,0);
 assert.equal(second.prepare('SELECT COUNT(*) n FROM wholesale_prices').get().n,0);
 second.exec('DELETE FROM inventory_balances');
 const third=fixture().sqlite;
 t.after(()=>third.close());
 assert.deepEqual(schema(third),initial);
 assert.equal(third.prepare('SELECT COUNT(*) n FROM inventory_balances').get().n,6);
 assert.equal(third.prepare('SELECT COUNT(*) n FROM wholesale_prices').get().n,2);
 assert.equal(first.prepare('SELECT COUNT(*) n FROM inventory_balances WHERE qty=345').get().n,6);
});
