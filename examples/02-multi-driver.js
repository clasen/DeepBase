// Example 2: Multi-driver with SQLite primary and JSON backup
import DeepBase from '../packages/core/src/index.js';
import { resolvePath } from '../packages/core/src/path.js';
import JsonDriver from '../packages/driver-json/src/index.js';
import SqliteDriver from '../packages/driver-sqlite/src/index.js';

const dataPath = resolvePath(import.meta.url, './data');

async function main() {
  console.log('🌳 DeepBase Example 2: Multi-Driver (SQLite + JSON)\n');
  
  // Create DeepBase with SQLite primary and JSON backup
  const db = new DeepBase([
    new SqliteDriver({ 
      name: 'example2', 
      path: dataPath
    }),
    new JsonDriver({ 
      name: 'backup', 
      path: dataPath
    })
  ], {
    writeAll: true,           // Write to all drivers
    readFirst: true,          // Read from first available
    failOnPrimaryError: false // Continue if SQLite fails
  });
  
  const result = await db.connect();
  console.log(`✅ Connected: ${result.connected}/${result.total} drivers\n`);
  
  // Write data (goes to both SQLite and JSON)
  await db.set('app', 'version', '1.0.0');
  await db.set('app', 'name', 'MyApp');
  console.log('📝 Wrote to all drivers');
  
  const userPath = await db.add('users', { 
    name: 'Charlie', 
    email: 'charlie@example.com',
    role: 'admin'
  });
  console.log('👤 Added user:', userPath);
  
  // Read data (from first available - SQLite)
  const app = await db.get('app');
  const user = await db.get(...userPath);
  
  console.log('\n📊 Data:');
  console.log('App:', app);
  console.log('User:', user);
  
  // If SQLite fails, it will read from JSON automatically
  console.log('\n💡 Note: If SQLite fails, data will be read from JSON backup');
  
  await db.disconnect();
  console.log('\n✅ Disconnected from all drivers');
}

main().catch(console.error);
