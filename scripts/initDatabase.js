import { supabaseAdmin } from '../config/database.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Read and execute SQL file
async function executeSQLFile(filePath) {
  try {
    const sql = fs.readFileSync(filePath, 'utf8');
    console.log(`Executing ${path.basename(filePath)}...`);
    
    const { error } = await supabaseAdmin.rpc('exec_sql', { sql_query: sql });
    
    if (error) {
      console.error(`Error executing ${path.basename(filePath)}:`, error);
      return false;
    }
    
    console.log(`✅ Successfully executed ${path.basename(filePath)}`);
    return true;
  } catch (error) {
    console.error(`Error reading ${filePath}:`, error);
    return false;
  }
}

// Initialize database with schema and sample data
async function initializeDatabase() {
  console.log('🚀 Initializing AgriConnect Database...\n');
  
  try {
    // Test connection
    const { data, error } = await supabaseAdmin.from('information_schema.tables').select('table_name').limit(1);
    if (error) {
      console.error('❌ Database connection failed:', error.message);
      return;
    }
    console.log('✅ Database connection successful\n');
    
    // Execute schema migration
    const schemaPath = path.join(__dirname, '../supabase/migrations/20250913113632_falling_block.sql');
    const schemaSuccess = await executeSQLFile(schemaPath);
    
    if (!schemaSuccess) {
      console.error('❌ Failed to create database schema');
      return;
    }
    
    // Execute data seeding
    const seedPath = path.join(__dirname, '../supabase/migrations/20250913113707_fragrant_breeze.sql');
    const seedSuccess = await executeSQLFile(seedPath);
    
    if (!seedSuccess) {
      console.error('❌ Failed to seed sample data');
      return;
    }
    
    // Verify tables were created
    console.log('\n📊 Verifying database tables...');
    const tables = ['farmers', 'buyers', 'transactions', 'market_prices', 'ussd_sessions'];
    
    for (const table of tables) {
      const { data, error } = await supabaseAdmin.from(table).select('*').limit(1);
      if (error) {
        console.error(`❌ Table '${table}' not found or accessible:`, error.message);
      } else {
        console.log(`✅ Table '${table}' created successfully`);
      }
    }
    
    // Show sample data counts
    console.log('\n📈 Sample data summary:');
    for (const table of tables) {
      try {
        const { count, error } = await supabaseAdmin.from(table).select('*', { count: 'exact', head: true });
        if (!error) {
          console.log(`   ${table}: ${count} records`);
        }
      } catch (err) {
        console.log(`   ${table}: Unable to count records`);
      }
    }
    
    console.log('\n🎉 Database initialization completed successfully!');
    console.log('You can now use all API endpoints with real database data.');
    
  } catch (error) {
    console.error('❌ Database initialization failed:', error);
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  initializeDatabase();
}

export { initializeDatabase };
export default { initializeDatabase };
