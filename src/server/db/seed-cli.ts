import 'dotenv/config';
import { openDatabase } from './schema.js';
import { seedCatalog } from './seed.js';

const dbPath = process.env.DATABASE_PATH ?? './data/twiggy.db';
const db = openDatabase(dbPath);
const result = seedCatalog(db);
console.log(`Seeded Twiggy database (${dbPath}): ${result.restaurants} restaurants, ${result.dishes} dishes.`);
db.close();
