import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'aidrive',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'ai_drive',
    multipleStatements: true,
  });
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
  console.log('Applying schema.sql ...');
  await conn.query(sql);
  console.log('✅ Migration complete');
  await conn.end();
}

main().catch(e => { console.error('❌ Migration failed:', e); process.exit(1); });
