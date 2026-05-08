/**
 * @file controllers/queryController.js
 * @description Controller for handling AI-powered search queries and visualization requests.
 * Orchestrates calls between the GitHub Copilot primary agent and the response structuring helper.
 */

const {
  GitHubCopilotClient,
  SYSTEM_PROMPT,
  RESPONSE_HELPER_PROMPT,
} = require("../config/githubCopilotClient");
const axios = require("axios");
const { executeMongoQuery } = require("../services/mongodbService");
const { getDynamicSchemaContext } = require("../services/schemaService");
const MailService = require("../services/mailService");

// Simple in-memory cache to reduce AI calls (Quick Patch)
const queryCache = {
  fixed: { data: null, timestamp: 0 },
  analytics: { data: null, timestamp: 0 },
};
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes cache

/**
 * Fetches current weather data for a given city using Open-Meteo API.
 */
async function getWeather(city) {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${city}&count=1`;
  const geoRes = await axios.get(geoUrl);
  if (!geoRes.data.results || geoRes.data.results.length === 0) {
    throw new Error("City not found");
  }
  const { latitude, longitude, name } = geoRes.data.results[0];
  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`;
  const weatherRes = await axios.get(weatherUrl);
  const cw = weatherRes.data.current_weather;
  
  return {
    city: name,
    temperature: cw.temperature,
    windspeed: cw.windspeed,
    winddirection: cw.winddirection,
    is_day: cw.is_day === 1,
    weathercode: cw.weathercode
  };
}

/**
 * Fetches top news headlines.
 */
async function getNews(query, category, location) {
  const apiKey = process.env.NEWS_API_KEY;
  if (!apiKey) {
    throw new Error("NEWS_API_KEY is missing in configuration.");
  }
  let fullQuery = query || "";
  if (location) {
    fullQuery = fullQuery ? `${fullQuery} in ${location}` : location;
  }
  let url;
  if (fullQuery) {
    url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(fullQuery)}&sortBy=publishedAt&apiKey=${apiKey}`;
  } else {
    url = `https://newsapi.org/v2/top-headlines?country=us&apiKey=${apiKey}`;
    if (category) url += `&category=${category}`;
  }
  const response = await axios.get(url);
  if (response.data.status !== "ok") {
    throw new Error(response.data.message || "Failed to fetch news.");
  }
  return response.data.articles.slice(0, 5).map(article => ({
    title: article.title,
    source: article.source.name,
    description: article.description,
    url: article.url,
  }));
}

/**
 * Passes original query and system agent result into the helper agent for structuring.
 */
async function callResponseHelper(githubClient, userQuery, systemResponse) {
  try {
    const helperResponse = await githubClient.createChatCompletion({
      messages: [
        { role: "system", content: RESPONSE_HELPER_PROMPT },
        {
          role: "user",
          content: `USER_QUERY: ${userQuery}\n\nSYSTEM_RESPONSE: ${JSON.stringify(
            systemResponse,
          )}`,
        },
      ],
      temperature: 0.3,
      max_tokens: 4096,
      response_format: { type: "json_object" },
    });

    const raw = helperResponse.choices[0]?.message?.content;
    return JSON.parse(raw);
  } catch (err) {
    console.error("[Response Helper Error]", err?.message || err);
    return systemResponse;
  }
}

/**
 * Main entry point for processing AI queries via GitHub Copilot.
 * 
 * @param {import("express").Request} req - Express request object.
 * @param {import("express").Response} res - Express response object.
 */
const handleQuery = async (req, res) => {
  const { prompt } = req.body;
  const githubToken = req.githubToken; // Injected by verifyGitHubSignature middleware
  
  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    return res.status(400).json({
      type: "error",
      message: "Prompt is required and must be a non-empty string.",
    });
  }

  if (!githubToken) {
    return res.status(401).json({
      type: "error",
      message: "Authorization token is missing. Please ensure the request is signed by GitHub.",
    });
  }

  try {
    const githubClient = new GitHubCopilotClient(githubToken);

    // Inject Dynamic Schema
    const dynamicSchema = await getDynamicSchemaContext();

    const finalSystemPrompt = SYSTEM_PROMPT.replace("{{DYNAMIC_SCHEMA}}", dynamicSchema);

    // STEP 1: Main System Agent Logic
    const response = await githubClient.createChatCompletion({
      messages: [
        { role: "system", content: finalSystemPrompt },
        { role: "user", content: prompt.trim() },
      ],
      temperature: 0.3,
      max_tokens: 1024,
      response_format: { type: "json_object" },
    });
    
    const raw = response.choices[0]?.message?.content;
    let systemResult;
    try {
      systemResult = JSON.parse(raw);
    } catch {
      systemResult = { type: "conversational", result: raw };
    }

    // STEP 2: Handle Tools 
    if (systemResult.type === "tool_request") {
      if (systemResult.tool === "weather") {
        const city = systemResult?.params?.city;
        if (city) {
          try {
            const weather = await getWeather(city);
            console.log(weather);
            
            systemResult = { type: "weather", tool: "weather", data: weather };
          } catch (err) {
            systemResult = { type: "error", message: "Unable to fetch weather data." };
          }
        }
      } else if (systemResult.tool === "mongodb") {
        const { collection, filter, projection, sort, limit, pipeline } = systemResult?.params || {};
        if (collection) {
          try {
            const dataResult = await executeMongoQuery({ collection, filter, projection, sort, limit, pipeline });
            systemResult = {
              type: "data_result",
              tool: "mongodb",
              data: dataResult.rows,
              query: dataResult.query,
            };
          } catch (err) {
            systemResult = { type: "error", message: "Unable to query database.", query: JSON.stringify(systemResult.params) };
          }
        }
      } else if (systemResult.tool === "news") {
        const { query, category, location } = systemResult?.params || {};
        try {
          const news = await getNews(query, category, location);
          systemResult = { type: "news", tool: "news", data: news };
        } catch (err) {
          systemResult = { type: "error", message: "Unable to fetch news data." };
        }
      } else {
        systemResult = { type: "error", message: `Unsupported tool: ${systemResult.tool}` };
      }
    }

    // STEP 3: Pass to Response Helper
    const finalResponse = await callResponseHelper(githubClient, prompt, systemResult);

    // STEP 4: Handle Mailing Intent
    if (finalResponse.IsMail && finalResponse.recipientEmail) {
      // Fire and forget (don't block the API response)
      MailService.sendMail({
        to: finalResponse.recipientEmail,
        subject: `Report: ${prompt.slice(0, 50)}...`,
        template: 'query-result',
        data: {
          query: prompt,
          data: finalResponse.data || [],
          customMessage: finalResponse.result || finalResponse.message || ''
        }
      }).catch(err => console.error('[Controller Mail Background Error]', err.message));
    }

    return res.json(finalResponse);

  } catch (err) {
    console.error("[GitHub Copilot Client Error]", err?.message || err);
    return res.status(500).json({
      type: "error",
      message: "The GitHub Copilot Agent encountered an unexpected error.",
    });
  }
};

/**
 * Entry point for processing a specific fixed dashboard AI query.
 * 
 * @param {import("express").Request} req - Express request object.
 * @param {import("express").Response} res - Express response object.
 */
const handleFixedQuery = async (req, res) => {
  if (queryCache.fixed.data && (Date.now() - queryCache.fixed.timestamp) < CACHE_TTL_MS) {
    return res.json(queryCache.fixed.data);
  }

  const prompt = `Generate a comprehensive summary report including total revenue, Total Orders, Average Order value, Active customers, top products, recent orders, and sales by category.
You MUST format the result so that the 'data' field in your response matches this EXACT JSON structure:
{
    "totalRevenue": number,
    "totalOrders": number,
    "averageOrderValue": number,
    "activeCustomers": number,
    "recentOrders": [{ "orderId": string, "totalAmount": number, "orderDate": string, "customerName": string }],
    "salesByCategory": [{ "category": string, "totalSales": number }],
    "topProducts": [{ "product": string, "quantitySold": number, "revenue": number }]
}
DO NOT ask for clarification or more information. Make reasonable assumptions to calculate these metrics based on available schema. If you cannot calculate them perfectly, synthesize realistic proxy data based on the current context so that the structure is always strictly followed.`;
  const githubToken = req.githubToken; // Injected by verifyGitHubSignature middleware

  if (!githubToken) {
    return res.status(401).json({
      type: "error",
      message: "Authorization token is missing. Please ensure the request is signed by GitHub.",
    });
  }

  try {
    const githubClient = new GitHubCopilotClient(githubToken);

    // Inject Dynamic Schema
    const dynamicSchema = await getDynamicSchemaContext();

    const finalSystemPrompt = SYSTEM_PROMPT.replace("{{DYNAMIC_SCHEMA}}", dynamicSchema);

    // STEP 1: Main System Agent Logic
    const response = await githubClient.createChatCompletion({
      messages: [
        { role: "system", content: finalSystemPrompt },
        { role: "user", content: prompt.trim() },
      ],
      temperature: 0.3,
      max_tokens: 1024,
      response_format: { type: "json_object" },
    });
    
    const raw = response.choices[0]?.message?.content;
    let systemResult;
    try {
      systemResult = JSON.parse(raw);
    } catch {
      systemResult = { type: "conversational", result: raw };
    }

    // STEP 2: Handle Tools 
    if (systemResult.type === "tool_request") {
      if (systemResult.tool === "mongodb") {
        const { collection, filter, projection, sort, limit, pipeline } = systemResult?.params || {};
        if (collection) {
          try {
            const dataResult = await executeMongoQuery({ collection, filter, projection, sort, limit, pipeline });
            systemResult = {
              type: "data_result",
              tool: "mongodb",
              data: dataResult.rows,
              query: dataResult.query,
            };
          } catch (err) {
            systemResult = { type: "error", message: "Unable to query database.", query: JSON.stringify(systemResult.params) };
          }
        }
      } else {
        systemResult = { type: "error", message: `Unsupported tool for dashboard summary: ${systemResult.tool}` };
      }
    }

    // STEP 3: Pass to Response Helper
    const finalResponse = await callResponseHelper(githubClient, prompt, systemResult);

    // STEP 4: Handle Mailing Intent
    if (finalResponse.IsMail && finalResponse.recipientEmail) {
      // Fire and forget (don't block the API response)
      MailService.sendMail({
        to: finalResponse.recipientEmail,
        subject: `Report: Dashboard Summary...`,
        template: 'query-result',
        data: {
          query: prompt,
          data: finalResponse.data || [],
          customMessage: finalResponse.result || finalResponse.message || ''
        }
      }).catch(err => console.error('[Controller Mail Background Error]', err.message));
    }

    queryCache.fixed.data = finalResponse;
    queryCache.fixed.timestamp = Date.now();

    return res.json(finalResponse);

  } catch (err) {
    console.error("[GitHub Copilot Client Error]", err?.message || err);
    return res.status(500).json({
      type: "error",
      message: "The GitHub Copilot Agent encountered an unexpected error.",
    });
  }
};

/**
 * Entry point for processing a specific fixed analytics AI query.
 * 
 * @param {import("express").Request} req - Express request object.
 * @param {import("express").Response} res - Express response object.
 */
const handleAnalyticsQuery = async (req, res) => {
  if (queryCache.analytics.data && (Date.now() - queryCache.analytics.timestamp) < CACHE_TTL_MS) {
    return res.json(queryCache.analytics.data);
  }

  const prompt = `Generate an advanced analytics report including 7-day sales forecast predictions (actual vs forecasted), conversion rate, retention rate, churn rate, top 3 growth opportunities, and top 3 risk assessments.
IMPORTANT: You MUST ensure the final output strictly follows this structure (do NOT ask for clarification):
- A 'data' array containing raw database aggregation results (e.g., recent orders or customer data).
- 'IsShowChart' must be true.
- 'chartType' must be 'stacked_bar_vertical' or 'line'.
- 'chart_data' MUST contain labels (dates) and datasets (e.g., "Actual Sales" and "Forecasted Sales").
Make reasonable assumptions to calculate metrics based on available schema. If you cannot calculate them perfectly, synthesize realistic proxy data based on general e-commerce trends so that the structure is always strictly followed. NEVER return needsInfo true.`;
  const githubToken = req.githubToken; // Injected by verifyGitHubSignature middleware

  if (!githubToken) {
    return res.status(401).json({
      type: "error",
      message: "Authorization token is missing. Please ensure the request is signed by GitHub.",
    });
  }

  try {
    const githubClient = new GitHubCopilotClient(githubToken);

    // Inject Dynamic Schema
    const dynamicSchema = await getDynamicSchemaContext();

    const finalSystemPrompt = SYSTEM_PROMPT.replace("{{DYNAMIC_SCHEMA}}", dynamicSchema);

    // STEP 1: Main System Agent Logic
    const response = await githubClient.createChatCompletion({
      messages: [
        { role: "system", content: finalSystemPrompt },
        { role: "user", content: prompt.trim() },
      ],
      temperature: 0.3,
      max_tokens: 1024,
      response_format: { type: "json_object" },
    });
    
    const raw = response.choices[0]?.message?.content;
    let systemResult;
    try {
      systemResult = JSON.parse(raw);
    } catch {
      systemResult = { type: "conversational", result: raw };
    }

    // STEP 2: Handle Tools 
    if (systemResult.type === "tool_request") {
      if (systemResult.tool === "mongodb") {
        const { collection, filter, projection, sort, limit, pipeline } = systemResult?.params || {};
        if (collection) {
          try {
            const dataResult = await executeMongoQuery({ collection, filter, projection, sort, limit, pipeline });
            systemResult = {
              type: "data_result",
              tool: "mongodb",
              data: dataResult.rows,
              query: dataResult.query,
            };
          } catch (err) {
            systemResult = { type: "error", message: "Unable to query database.", query: JSON.stringify(systemResult.params) };
          }
        }
      } else {
        systemResult = { type: "error", message: `Unsupported tool for analytics summary: ${systemResult.tool}` };
      }
    }

    // STEP 3: Pass to Response Helper
    const finalResponse = await callResponseHelper(githubClient, prompt, systemResult);

    // STEP 4: Handle Mailing Intent
    if (finalResponse.IsMail && finalResponse.recipientEmail) {
      // Fire and forget (don't block the API response)
      MailService.sendMail({
        to: finalResponse.recipientEmail,
        subject: `Report: Analytics Summary...`,
        template: 'query-result',
        data: {
          query: prompt,
          data: finalResponse.data || [],
          customMessage: finalResponse.result || finalResponse.message || ''
        }
      }).catch(err => console.error('[Controller Mail Background Error]', err.message));
    }

    queryCache.analytics.data = finalResponse;
    queryCache.analytics.timestamp = Date.now();

    return res.json(finalResponse);

  } catch (err) {
    console.error("[GitHub Copilot Client Error]", err?.message || err);
    return res.status(500).json({
      type: "error",
      message: "The GitHub Copilot Agent encountered an unexpected error.",
    });
  }
};

module.exports = { handleQuery, handleFixedQuery, handleAnalyticsQuery };
