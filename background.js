/* SellerMind Pro v1.2 — Background Service Worker
 * Product research = inline page scraping ONLY.
 * ZERO content scripts injected into Amazon/Easync.
 * ZERO files loaded on non-eBay pages.
 */

importScripts("providers.js");

let researchFlow = null;
let flowTimer = null;
const FLOW_TIMEOUT = 30000;

// ===== Message Handling =====
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  if (request.action === "callClaude") {
    handleClaudeRequest(request)
      .then(r => sendResponse({ success: true, data: r }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (request.action === "startRufusFlow") {
    startProductResearch(request, sender);
    sendResponse({ status: "started" });
    return true;
  }

  if (request.action === "saveToHistory") {
    saveResponseHistory(request.data);
    sendResponse({ success: true });
    return true;
  }

  if (request.action === "getStats") {
    getResponseStats()
      .then(s => sendResponse({ success: true, data: s }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (request.action === "exportSettings") {
    exportAllSettings()
      .then(d => sendResponse({ success: true, data: d }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }

  if (request.action === "importSettings") {
    importAllSettings(request.data)
      .then(() => sendResponse({ success: true }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
});

// ===== Product Research =====
// 1. Find ASIN (Easync or Amazon search)
// 2. Open product page in background tab
// 3. Scrape product info with inline executeScript
// 4. Close tab, send data to eBay
// NO Rufus. NO file injection. Just scraping.

async function startProductResearch(request, sender) {
  if (researchFlow) cleanupFlow();

  researchFlow = {
    ebayTabId: sender.tab.id,
    title: request.title,
    question: request.question,
    tabIds: []
  };

  flowTimer = setTimeout(() => {
    if (researchFlow) {
      sendToEbay({ answer: null, error: "Araştırma zaman aşımına uğradı." });
      cleanupFlow();
    }
  }, FLOW_TIMEOUT);

  try {
    const settings = await getSettings();
    let asin = null;
    let matchSource = null;

    // Primary: instant lookup of the eBay item ID in the uploaded CSV product
    // list (Target Product Id -> Source Product Id/ASIN). No tab, no Easync.
    const productMap = settings.productMap || {};
    if (request.itemId && productMap[request.itemId]) {
      asin = String(productMap[request.itemId]).toUpperCase();
      matchSource = "csv";
    }
    // Fallback: Amazon search by title when the item isn't in the CSV.
    if (!asin && request.title) {
      asin = await findAsinFromAmazonSearch(request.title);
      if (asin) matchSource = "amazon-search";
    }
    if (!asin) {
      sendToEbay({ answer: null, error: "Ürün listesinde (CSV) eşleşme yok ve Amazon aramasında bulunamadı." });
      cleanupFlow();
      return;
    }

    const url = `https://www.amazon.com/dp/${asin}`;
    const productData = await scrapeAmazonProduct(asin);

    if (productData) {
      sendToEbay({ answer: productData, asin, url, source: matchSource });
    } else {
      sendToEbay({ answer: null, asin, url, source: matchSource, error: "Ürün bilgisi kazınamadı; yine de Amazon sayfası eşleştirildi." });
    }
    cleanupFlow();

  } catch (err) {
    sendToEbay({ answer: null, error: err.message });
    cleanupFlow();
  }
}

function sendToEbay(data) {
  if (!researchFlow) return;
  try {
    chrome.tabs.sendMessage(researchFlow.ebayTabId, {
      action: "rufusResult", ...data, question: researchFlow?.question
    });
  } catch(e) {}
}

// ===== Amazon Search: Find ASIN (inline script) =====
function findAsinFromAmazonSearch(title) {
  return new Promise(resolve => {
    const q = title.replace(/[^\w\s-]/g, '').substring(0, 80);
    const url = `https://www.amazon.com/s?k=${encodeURIComponent(q)}`;
    chrome.tabs.create({ url, active: false }, tab => {
      researchFlow.tabIds.push(tab.id);
      waitForTab(tab.id, () => {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: function() {
            for (const sel of ['[data-asin]:not([data-asin=""])','.s-result-item[data-asin]']) {
              const el = document.querySelector(sel);
              if (el?.dataset?.asin && /^[A-Z0-9]{10}$/i.test(el.dataset.asin))
                return el.dataset.asin.toUpperCase();
            }
            for (const a of document.querySelectorAll('a[href*="/dp/"]')) {
              const m = a.href.match(/\/dp\/([A-Z0-9]{10})/i);
              if (m) return m[1].toUpperCase();
            }
            return null;
          }
        }, results => {
          safeCloseTab(tab.id);
          resolve(results?.[0]?.result || null);
        });
      }, 6000);
    });
  });
}

// ===== Amazon Product Scraper (inline script) =====
function scrapeAmazonProduct(asin) {
  return new Promise(resolve => {
    const url = `https://www.amazon.com/dp/${asin}`;
    chrome.tabs.create({ url, active: false }, tab => {
      researchFlow.tabIds.push(tab.id);
      waitForTab(tab.id, () => {
        chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: function() {
            const g = s => document.querySelector(s)?.textContent?.trim() || '';
            const title = g('#productTitle') || g('h1 span');
            const price = g('.a-price .a-offscreen') || g('#priceblock_ourprice') || g('.a-price-whole');
            const rating = g('#acrPopover .a-icon-alt');
            const bullets = [];
            document.querySelectorAll('#feature-bullets li span.a-list-item, #feature-bullets li').forEach(li => {
              const t = li.textContent?.trim();
              if (t && t.length > 5 && !t.includes('Make sure')) bullets.push(t);
            });
            const specs = {};
            document.querySelectorAll('#productDetails_techSpec_section_1 tr, #prodDetails tr, .a-keyvalue tr').forEach(tr => {
              const k = tr.querySelector('th, td:first-child')?.textContent?.trim();
              const v = tr.querySelector('td:last-child')?.textContent?.trim();
              if (k && v && k !== v) specs[k] = v;
            });
            document.querySelectorAll('#detailBullets_feature_div li').forEach(li => {
              const p = li.textContent?.trim()?.split(':');
              if (p?.length >= 2) specs[p[0].trim()] = p.slice(1).join(':').trim();
            });
            const desc = g('#productDescription p') || g('#productDescription');
            let txt = '';
            if (title) txt += 'Product: ' + title + '\n';
            if (price) txt += 'Price: ' + price + '\n';
            if (rating) txt += 'Rating: ' + rating + '\n';
            if (bullets.length) txt += '\nFeatures:\n' + bullets.slice(0, 8).map(b => '- ' + b).join('\n') + '\n';
            if (Object.keys(specs).length) {
              txt += '\nSpecs:\n';
              for (const [k,v] of Object.entries(specs)) txt += '- ' + k + ': ' + v + '\n';
            }
            if (desc) txt += '\nDescription: ' + desc.substring(0, 400) + '\n';
            return txt || null;
          }
        }, results => {
          safeCloseTab(tab.id);
          resolve(results?.[0]?.result || null);
        });
      }, 6000);
    });
  });
}

// ===== Helpers =====
function waitForTab(tabId, callback, maxWait = 6000) {
  let done = false;
  const finish = () => { if (!done) { done = true; callback(); } };
  chrome.tabs.onUpdated.addListener(function listener(tid, info) {
    if (tid === tabId && info.status === "complete") {
      chrome.tabs.onUpdated.removeListener(listener);
      setTimeout(finish, 1500);
    }
  });
  setTimeout(finish, maxWait + 2000);
}

function safeCloseTab(id) { try { chrome.tabs.remove(id); } catch(e) {} }

function cleanupFlow() {
  if (flowTimer) { clearTimeout(flowTimer); flowTimer = null; }
  if (researchFlow) { researchFlow.tabIds.forEach(safeCloseTab); researchFlow = null; }
}

// ===== AI Provider Dispatch (OpenRouter / Claude / Gemini / GPT / DeepSeek) =====
async function handleClaudeRequest(req) {
  const s = await getSettings();
  const provider = resolveProvider(req.provider || s.provider);
  const cfg = AI_PROVIDERS[provider];
  const apiKey = s[cfg.keyField];
  if (!apiKey) throw new Error(`${cfg.label} API anahtarı ayarlanmamış.`);
  const model = resolveModel(provider, req.model || s[cfg.modelField]);

  if (provider === "anthropic") return handleAnthropicRequest(req, apiKey, model);
  if (provider === "gemini") return handleGeminiRequest(req, apiKey, model);
  return handleOpenAICompatibleRequest(req, apiKey, model, provider);
}

// ===== OpenAI uyumlu API'ler (OpenRouter / OpenAI / DeepSeek) =====
const OPENAI_COMPATIBLE = {
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    tokenField: "max_tokens",
    temperature: true,
    headers: { "X-OpenRouter-Title": "SellerMind Pro" }
  },
  openai: {
    // GPT-5 ailesi max_tokens'ı reddeder ve temperature'ı desteklemez.
    url: "https://api.openai.com/v1/chat/completions",
    tokenField: "max_completion_tokens",
    temperature: false
  },
  deepseek: {
    url: "https://api.deepseek.com/chat/completions",
    tokenField: "max_tokens",
    temperature: true
  }
};

async function handleOpenAICompatibleRequest(req, apiKey, model, provider) {
  const api = OPENAI_COMPATIBLE[provider];
  const body = {
    model,
    messages: [
      { role: "system", content: req.systemPrompt },
      ...(req.messages || [])
    ]
  };
  body[api.tokenField] = req.maxTokens || 600;
  if (api.temperature) body.temperature = req.temperature || 0.3;

  const res = await fetch(api.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      ...(api.headers || {})
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `API hatası: ${res.status}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error("Model boş yanıt döndürdü.");
  return text;
}

// ===== Gemini API =====
async function handleGeminiRequest(req, apiKey, model) {
  // Gemini "assistant" yerine "model" rolü kullanır ve sistem promptunu ayrı alır.
  const contents = (req.messages || []).map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.systemPrompt }] },
        contents,
        generationConfig: {
          temperature: req.temperature || 0.3,
          maxOutputTokens: req.maxTokens || 600
        }
      })
    }
  );
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `API hatası: ${res.status}`);
  }
  const data = await res.json();
  // Yanıt birden fazla parçaya bölünebilir; metin parçalarını birleştir.
  const text = (data?.candidates?.[0]?.content?.parts || [])
    .map(p => p.text)
    .filter(Boolean)
    .join("");
  if (!text) throw new Error("Model boş yanıt döndürdü.");
  return text;
}

// ===== Claude (Anthropic) API =====
async function handleAnthropicRequest(req, apiKey, model) {
  const body = {
    model,
    max_tokens: req.maxTokens || 600,
    system: req.systemPrompt,
    messages: (req.messages || [])
  };
  // temperature is only accepted on Haiku 4.5 (removed on Sonnet 5 / Opus 4.8 → 400)
  if (model === "claude-haiku-4-5") body.temperature = req.temperature || 0.3;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `API hatası: ${res.status}`);
  }
  const data = await res.json();
  const text = data?.content?.[0]?.text;
  if (!text) throw new Error("Model boş yanıt döndürdü.");
  return text;
}

// ===== Settings / History / Export =====
function getSettings() { return new Promise(r => chrome.storage.local.get(null, r)); }

function saveResponseHistory(entry) {
  chrome.storage.local.get(["responseHistory"], d => {
    const h = d.responseHistory || [];
    h.unshift({ ...entry, timestamp: Date.now() });
    if (h.length > 500) h.length = 500;
    chrome.storage.local.set({ responseHistory: h });
  });
}

function getResponseStats() {
  return new Promise(resolve => {
    chrome.storage.local.get(["responseHistory"], d => {
      const h = d.responseHistory || [];
      const now = Date.now(), day = 86400000;
      const s = { totalResponses: h.length, todayResponses: 0, weekResponses: 0, avgRating: 0, sentimentBreakdown: { positive: 0, negative: 0, neutral: 0 } };
      let rated = 0;
      h.forEach(e => {
        if (now - e.timestamp < day) s.todayResponses++;
        if (now - e.timestamp < day * 7) s.weekResponses++;
        if (e.rating) { s.avgRating += e.rating; rated++; }
        if (e.sentiment) s.sentimentBreakdown[e.sentiment]++;
      });
      if (rated) s.avgRating = (s.avgRating / rated).toFixed(1);
      resolve(s);
    });
  });
}

// API anahtarları yedeğe hiç yazılmaz ve yedekten hiç okunmaz.
const API_KEY_FIELDS = Object.values(AI_PROVIDERS).map(p => p.keyField);

function exportAllSettings() {
  return new Promise(r => chrome.storage.local.get(null, d => {
    API_KEY_FIELDS.forEach(f => delete d[f]);
    r(d);
  }));
}

function importAllSettings(data) {
  const clean = { ...data };
  API_KEY_FIELDS.forEach(f => delete clean[f]);
  return new Promise(r => chrome.storage.local.get(API_KEY_FIELDS, current => {
    chrome.storage.local.set({ ...clean, ...current }, r);
  }));
}

// ===== Shortcuts & Context Menu =====
chrome.commands.onCommand.addListener(cmd => {
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
    if (tabs[0]) chrome.tabs.sendMessage(tabs[0].id, { action: cmd });
  });
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "sellermind-reply",
    title: "SellerMind: Bu mesaja AI yanıt oluştur",
    contexts: ["selection"],
    documentUrlPatterns: ["*://*.ebay.com/*", "*://*.ebay.co.uk/*"]
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "sellermind-reply" && info.selectionText)
    chrome.tabs.sendMessage(tab.id, { action: "contextMenuReply", text: info.selectionText });
});
