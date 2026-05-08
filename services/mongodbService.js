/**
 * @file services/mongodbService.js
 * @description Service for interacting with MongoDB.
 * Handles dynamic queries and aggregations.
 */

const mongoose = require('mongoose');

/**
 * Executes a MongoDB query or aggregation.
 * 
 * @param {Object} params - Query parameters.
 * @param {string} params.collection - The collection name.
 * @param {Object} [params.filter] - Filter for find().
 * @param {Object} [params.projection] - Projection for find().
 * @param {Object} [params.sort] - Sort for find().
 * @param {number} [params.limit] - Limit for find().
 * @param {Array} [params.pipeline] - Pipeline for aggregate().
 * @returns {Promise<{rows: any[], query: string}>} The query results and a description of the query.
 */
async function executeMongoQuery({ collection, filter, projection, sort, limit, pipeline }) {
  try {
    const db = mongoose.connection.db;
    if (!db) {
      throw new Error('Database connection not established.');
    }

    const coll = db.collection(collection);
    let results;
    let queryDesc;

    if (pipeline) {
      // Execute Aggregation
      results = await coll.aggregate(pipeline).toArray();
      queryDesc = `db.collection('${collection}').aggregate(${JSON.stringify(pipeline)})`;
    } else {
      // Execute Find
      let cursor = coll.find(filter || {});
      if (projection) cursor = cursor.project(projection);
      if (sort) cursor = cursor.sort(sort);
      if (limit) cursor = cursor.limit(limit);
      
      results = await cursor.toArray();
      queryDesc = `db.collection('${collection}').find(${JSON.stringify(filter || {})})`;
    }

    return {
      rows: results,
      query: queryDesc
    };
  } catch (error) {
    console.error('[MongoDB Service Error]', error.message);
    throw error;
  }
}

module.exports = {
  executeMongoQuery
};
