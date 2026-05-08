/**
 * @file routes/query.js
 * @description API routes for AI-powered data queries and visualizations.
 */

const express = require("express");
const { handleQuery, handleFixedQuery, handleAnalyticsQuery } = require("../controllers/queryController");
const { verifyGitHubSignature } = require("../middleware/tokenMiddleware");
const { ensureJsonBody } = require("../middleware/bodyParseMiddleware");
const router = express.Router();

/**
 * Handle natural language queries for data and visualizations.
 * 
 * @name POST /api/query
 */
router.post(
  "/query",
  express.raw({ type: "application/json" }),
  verifyGitHubSignature,
  ensureJsonBody,
  handleQuery
);

/**
 * Handle fixed dashboard summary query.
 * 
 * @name GET /api/dashboard-summary
 */
router.get(
  "/dashboard-summary",
  verifyGitHubSignature,
  handleFixedQuery
);

/**
 * Handle fixed analytics summary query.
 * 
 * @name GET /api/analytics-summary
 */
router.get(
  "/analytics-summary",
  verifyGitHubSignature,
  handleAnalyticsQuery
);

module.exports = router;
