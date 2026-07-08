import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { testConnection } from './config/database.js';
import { initializeDatabase } from './scripts/initDatabase.js';


// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();
console.log(process.env);

import farmersRoutes from './routes/farmersRoutes.js';
import buyersRoutes from './routes/buyersRoutes.js';
import transactionsRoutes from './routes/transactionsRoutes.js';
import ussdRoutes from './routes/ussdRoutes.js';

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api/farmers', farmersRoutes);
app.use('/api/buyers', buyersRoutes);
app.use('/api/transactions', transactionsRoutes);
app.use('/ussd', ussdRoutes);

// Root route - serve React app
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    error: 'Something went wrong!',
    message: err.message 
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ 
    error: 'Route not found',
    path: req.originalUrl 
  });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
  
  // Test database connection
  testConnection();

  // Initialize database if needed
  setTimeout(() => {
    console.log('\n🔄 Checking database initialization...');
    initializeDatabase();
  }, 2000);
});