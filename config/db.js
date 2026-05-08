/**
 * @file config/db.js
 * @description MongoDB connection configuration using Mongoose.
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGODB_URI = process.env.MONGODB_URI;

if (!MONGODB_URI) {
  console.warn('WARNING: MONGODB_URI is not defined in .env file.');
}

/**
 * Connects to MongoDB.
 */
const connectDB = async () => {
  try {
    if (!MONGODB_URI) {
      throw new Error('MONGODB_URI is required to connect to the database.');
    }
    
    await mongoose.connect(MONGODB_URI);
    console.log('[MongoDB] Connected successfully.');
  } catch (error) {
    console.error('[MongoDB] Connection error:', error.message);
    process.exit(1);
  }
};

module.exports = connectDB;
