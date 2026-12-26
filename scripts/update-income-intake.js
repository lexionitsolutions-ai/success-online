import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import assert from 'node:assert/strict';
import { createDatabase } from '../database.js';
import { serviceCatalog } from '../service-catalog.js';

if (existsSync('.env')) loadEnvFile('.env');
const db = createDatabase();
const income = serviceCatalog.find(service => service.slug === 'income-certificate');
try {
  await db.transaction(async () => {
    const variants = await db.all("SELECT v.id FROM variants v JOIN services s ON s.id=v.service_id WHERE s.slug='income-certificate' AND v.active=1");
    if (!variants.length) throw new Error('No active Income Certificate service found.');
    for (const variant of variants) {
      await db.run('UPDATE variants SET fields_json=$fields,documents_json=$documents,instructions=$instructions WHERE id=$id', {
        $fields: JSON.stringify(income.fields), $documents: JSON.stringify(income.documents), $instructions: income.instructions, $id: variant.id
      });
      const saved = await db.one('SELECT fields_json,documents_json FROM variants WHERE id=$id', { $id: variant.id });
      const fields = JSON.parse(saved.fields_json);
      assert.deepEqual(fields, income.fields);
      assert.deepEqual(JSON.parse(saved.documents_json), income.documents);
      console.log('Verified multiple Talathi Report pages enabled.');
      console.log('Verified ration card colours:', fields.find(field => field.label === 'Ration card colour').options.join(', '));
      console.log('Verified ration card areas:', fields.find(field => field.label === 'Ration card area').options.join(', '));
    }
  });
  console.log('Income Certificate intake options updated. Refresh the app to load them.');
} finally {
  await db.close();
}
