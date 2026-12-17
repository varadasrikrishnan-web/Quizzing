const crypto = require("node:crypto");

const DEFAULT_MODELS = {
  gemini: "gemini-3.5-flash",
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-haiku-latest",
};

const CATEGORIES = [
  "Geography & Landmarks",
  "History & Heritage",
  "Cuisine & Food Culture",
  "Arts, Music & Literature",
  "Science, Tech & Inventions",
  "Traditions, Festivals & Symbols",
  "Sports & Pop Culture",
  "Wildlife & Natural Wonders",
];

// Runtime config initialized from environment variables; can be updated via UI settings modal
const runtimeConfig = {
  provider: detectInitialProvider(),
  geminiApiKey: (process.env.GEMINI_API_KEY || "").trim(),
  openaiApiKey: (process.env.OPENAI_API_KEY || "").trim(),
  anthropicApiKey: (process.env.ANTHROPIC_API_KEY || "").trim(),
  model: (process.env.LLM_MODEL || "").trim(),
  baseUrl: (process.env.LLM_BASE_URL || "").trim(),
};

function detectInitialProvider() {
  const explicit = (process.env.LLM_PROVIDER || "").trim().toLowerCase();
  if (explicit && ["gemini", "openai", "anthropic"].includes(explicit)) {
    return explicit;
  }
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  return "gemini";
}

function maskKey(key) {
  if (!key) return null;
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function getActiveApiKey(provider = runtimeConfig.provider) {
  if (provider === "gemini") return runtimeConfig.geminiApiKey;
  if (provider === "openai") return runtimeConfig.openaiApiKey;
  if (provider === "anthropic") return runtimeConfig.anthropicApiKey;
  return "";
}

function getActiveModel(provider = runtimeConfig.provider) {
  return runtimeConfig.model || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini;
}

function getConfigStatus() {
  const provider = runtimeConfig.provider;
  const activeKey = getActiveApiKey(provider);
  const isOllamaLocal =
    provider === "openai" &&
    runtimeConfig.baseUrl &&
    runtimeConfig.baseUrl.includes("localhost");

  return {
    provider,
    model: getActiveModel(provider),
    baseUrl: runtimeConfig.baseUrl || null,
    configured: Boolean(activeKey) || Boolean(isOllamaLocal),
    maskedKey: maskKey(activeKey),
    availableProviders: {
      gemini: Boolean(runtimeConfig.geminiApiKey),
      openai: Boolean(runtimeConfig.openaiApiKey),
      anthropic: Boolean(runtimeConfig.anthropicApiKey),
    },
  };
}

function sanitizeBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  const port = String(Number(process.env.PORT) || 3000);
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      (parsed.port || "80") === port
    ) {
      throw new Error(
        `LLM Base URL (${trimmed}) points to this quiz app itself. Leave Base URL blank to use OpenAI's default API.`
      );
    }
  } catch (err) {
    if (err.message.includes("points to this quiz app")) throw err;
  }
  return trimmed.replace(/\/+$/, "");
}

function updateRuntimeConfig({ provider, apiKey, model, baseUrl }) {
  if (provider && ["gemini", "openai", "anthropic"].includes(provider)) {
    runtimeConfig.provider = provider;
  }
  const activeProvider = runtimeConfig.provider;
  if (typeof apiKey === "string" && apiKey.trim()) {
    if (activeProvider === "gemini") runtimeConfig.geminiApiKey = apiKey.trim();
    if (activeProvider === "openai") runtimeConfig.openaiApiKey = apiKey.trim();
    if (activeProvider === "anthropic") runtimeConfig.anthropicApiKey = apiKey.trim();
  }
  if (typeof model === "string") {
    runtimeConfig.model = model.trim();
  }
  if (typeof baseUrl === "string") {
    runtimeConfig.baseUrl = sanitizeBaseUrl(baseUrl);
  }
  return getConfigStatus();
}

async function parseJsonResponse(res, providerLabel) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(
      `${providerLabel} returned non-JSON response (HTTP ${res.status}). Check your LLM Base URL and API key.`
    );
  }
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `${providerLabel} API error (HTTP ${res.status})`
    );
  }
  return data;
}

function extractJson(text) {
  if (!text || typeof text !== "string") {
    throw new Error("Empty response received from LLM.");
  }
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Could not parse valid JSON from LLM response.");
  }
}

async function callLLMJson({ systemPrompt, userPrompt, temperature = 0.9 }) {
  const provider = runtimeConfig.provider;
  const model = getActiveModel(provider);
  const apiKey = getActiveApiKey(provider);
  const isLocalOpenAICompatible =
    provider === "openai" &&
    runtimeConfig.baseUrl &&
    (runtimeConfig.baseUrl.includes("localhost") ||
      runtimeConfig.baseUrl.includes("127.0.0.1"));

  if (!apiKey && !isLocalOpenAICompatible) {
    const err = new Error(
      `No API key configured for provider "${provider}". Open "LLM API Setup" in the top bar or add your key to .env.`
    );
    err.code = "LLM_NOT_CONFIGURED";
    throw err;
  }

  if (provider === "gemini") {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const generationConfig = {
      temperature,
      maxOutputTokens: 4096,
      responseMimeType: "application/json",
    };
    if (model.includes("2.5")) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig,
      }),
    });

    const data = await parseJsonResponse(res, "Gemini");
    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const rawText = parts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();

    if (!rawText) {
      const reason =
        data?.promptFeedback?.blockReason || candidate?.finishReason || "unknown";
      throw new Error(`Gemini returned an empty response (reason: ${reason}).`);
    }
    return { parsed: extractJson(rawText), provider: `gemini:${model}` };
  }

  if (provider === "openai") {
    const base = sanitizeBaseUrl(runtimeConfig.baseUrl) || "https://api.openai.com/v1";
    const endpoint = `${base}/chat/completions`;
    const headers = { "Content-Type": "application/json" };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });

    const data = await parseJsonResponse(res, "OpenAI");
    const choice = data?.choices?.[0];
    const msgContent = choice?.message?.content;
    const rawText = Array.isArray(msgContent)
      ? msgContent.map((p) => p?.text || "").join("")
      : msgContent;

    if (!rawText || !String(rawText).trim()) {
      const reason =
        choice?.message?.refusal || choice?.finish_reason || "empty message";
      throw new Error(`OpenAI returned an empty response (${reason}).`);
    }
    return { parsed: extractJson(rawText), provider: `openai:${model}` };
  }

  if (provider === "anthropic") {
    const endpoint = "https://api.anthropic.com/v1/messages";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature,
        system: `${systemPrompt}\nAlways respond with raw valid JSON only, no markdown fences.`,
        messages: [{ role: "user", content: userPrompt }],
      }),
    });

    const data = await parseJsonResponse(res, "Anthropic");
    const rawText = (data?.content || [])
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("")
      .trim();

    if (!rawText) {
      throw new Error(
        `Anthropic returned an empty response (${data?.stop_reason || "unknown"}).`
      );
    }
    return { parsed: extractJson(rawText), provider: `anthropic:${model}` };
  }

  throw new Error(`Unsupported LLM provider: ${provider}`);
}

function shuffleArray(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function generateQuizWithLLM({
  country,
  difficulty = "globetrotter",
  count = 5,
  questionStyle = "mixed",
  previouslyAsked = [],
}) {
  const safeCount = Math.min(Math.max(Number(count) || 5, 3), 8);
  const shortCount =
    questionStyle === "mcq"
      ? 0
      : safeCount >= 7
      ? 2
      : 1;
  const mcqCount = safeCount - shortCount;

  const shuffledCategories = shuffleArray(CATEGORIES).slice(0, safeCount);
  const entropySeed = crypto.randomBytes(4).toString("hex");

  const difficultyGuide = {
    explorer:
      "Accessible, fun, well-known general knowledge facts that curious travelers would enjoy.",
    globetrotter:
      "Balanced medium difficulty mixing iconic landmarks/culture with clever, surprising trivia.",
    mastermind:
      "Challenging deep-cut general knowledge spanning history, regional culture, science, and geography.",
  }[difficulty] || "Balanced medium general knowledge difficulty.";

  const exclusionBlock =
    previouslyAsked.length > 0
      ? `\nPREVIOUSLY ASKED QUESTIONS FOR THIS PLAYER ON ${country.toUpperCase()} (STRICTLY DO NOT REPEAT, REPHRASE, OR TEST THE SAME CORE FACT):\n${previouslyAsked
          .map((q, i) => `${i + 1}. ${q.question_text}`)
          .join("\n")}\n`
      : "";

  const systemPrompt = `You are Professor Hoot, the witty, accurate quizmaster for "You know, Generally", a country-based General Knowledge game show.
Return ONLY valid JSON matching the exact schema requested. Ensure all facts are historically and geographically accurate.`;

  const userPrompt = `Generate ${safeCount} brand-new General Knowledge questions specifically about **${country}**.

Quiz Parameters:
- Difficulty: ${difficulty} (${difficultyGuide})
- Session uniqueness seed: ${entropySeed}
- Question format mix: Exactly ${mcqCount} multiple-choice ("mcq") questions followed by or mixed with ${shortCount} short-answer ("short") questions.
- Suggested category spread (use diverse topics): ${shuffledCategories.join(", ")}
${exclusionBlock}
Rules:
1. Every question MUST be clearly and specifically about ${country}.
2. For "mcq" questions: provide exactly 4 plausible, distinct options (no "All of the above"), and set "correctAnswer" to the EXACT string of the correct option.
3. For "short" questions: ask a crisp question with a clear, concise factual answer (1 to 4 words, e.g., a city, dish, person, river, festival, or landmark). Provide "correctAnswer" and a helpful 1-line "hint" (without giving away the answer).
4. Keep question wording engaging, fun, and unambiguous.

Return JSON in this exact format:
{
  "countryIntro": "A lively 1-sentence welcome note about ${country} from Professor Hoot.",
  "questions": [
    {
      "id": "q1",
      "type": "mcq",
      "category": "Category name",
      "question": "Question text?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": "Option B",
      "hint": ""
    },
    {
      "id": "q2",
      "type": "short",
      "category": "Category name",
      "question": "Short answer question text?",
      "options": [],
      "correctAnswer": "Concise Answer",
      "hint": "Optional playful clue"
    }
  ]
}`;

  const { parsed, provider } = await callLLMJson({
    systemPrompt,
    userPrompt,
    temperature: 0.95,
  });

  if (!Array.isArray(parsed?.questions) || parsed.questions.length === 0) {
    throw new Error("LLM did not return a valid list of quiz questions.");
  }

  const normalizedPrevious = new Set(
    previouslyAsked.map((q) => q.question_text.trim().toLowerCase())
  );

  const sanitizedQuestions = parsed.questions
    .slice(0, safeCount)
    .map((q, index) => {
      const type = q.type === "short" ? "short" : "mcq";
      let options = Array.isArray(q.options)
        ? q.options.map((opt) => String(opt).trim()).filter(Boolean)
        : [];
      let correctAnswer = String(q.correctAnswer || "").trim();

      if (type === "mcq") {
        if (options.length < 2) {
          options = [correctAnswer || "Option A", "Option B", "Option C", "Option D"];
        }
        if (!options.includes(correctAnswer)) {
          correctAnswer = options[0];
        }
      } else {
        options = [];
      }

      return {
        id: `q${index + 1}`,
        type,
        category: String(q.category || "General Knowledge").trim(),
        question: String(q.question || "").trim(),
        options,
        correctAnswer,
        hint: String(q.hint || "").trim(),
      };
    })
    .filter(
      (q) =>
        q.question.length > 0 &&
        !normalizedPrevious.has(q.question.toLowerCase())
    );

  if (sanitizedQuestions.length === 0) {
    throw new Error("Generated questions overlapped with previous history. Please try again.");
  }

  return {
    countryIntro:
      String(parsed.countryIntro || "").trim() ||
      `Pack your curiosity — let's explore ${country}!`,
    questions: sanitizedQuestions,
    providerUsed: provider,
  };
}

async function evaluateQuizWithLLM({ country, difficulty, questions, userAnswers }) {
  const itemsForLLM = questions.map((q) => ({
    id: q.id,
    type: q.type,
    category: q.category,
    question: q.question,
    options: q.options,
    referenceAnswer: q.correctAnswer,
    userAnswer: String(userAnswers[q.id] || "").trim(),
  }));

  const systemPrompt = `You are Professor Hoot, the friendly and fair quiz evaluator for "You know, Generally".
Evaluate the player's submitted answers for a General Knowledge quiz about ${country}.
For "mcq" questions, an answer is correct only if it matches the referenceAnswer.
For "short" questions, use intelligent semantic grading:
- Award credit = 1 if the user's answer is factually equivalent (accept minor spelling mistakes, alternate transliterations, or common short names).
- Award credit = 0.5 if partially right or missing a key detail while showing real knowledge.
- Award credit = 0 if blank, off-topic, or incorrect.
Return ONLY valid JSON.`;

  const userPrompt = `Evaluate this ${difficulty} quiz on **${country}**:

${JSON.stringify(itemsForLLM, null, 2)}

Return JSON in this exact format:
{
  "hostSummary": "A warm, witty 1-2 sentence verdict from Professor Hoot celebrating their effort and mentioning ${country}.",
  "results": [
    {
      "id": "q1",
      "credit": 1,
      "feedback": "Short encouraging note directly addressing what the player answered.",
      "explanation": "Clear 1-2 sentence explanation of the correct answer.",
      "funFact": "A surprising bite-sized bonus fact related to this question."
    }
  ]
}`;

  let llmData = null;
  let providerUsed = null;
  let evaluationWarning = null;

  try {
    const response = await callLLMJson({
      systemPrompt,
      userPrompt,
      temperature: 0.4,
    });
    llmData = response.parsed;
    providerUsed = response.provider;
  } catch (err) {
    evaluationWarning = err.message;
  }

  const llmResultsById = new Map();
  if (Array.isArray(llmData?.results)) {
    for (const item of llmData.results) {
      if (item && item.id) {
        llmResultsById.set(String(item.id), item);
      }
    }
  }

  const evaluatedResults = questions.map((q) => {
    const userAnswer = String(userAnswers[q.id] || "").trim();
    const llmItem = llmResultsById.get(q.id);

    let credit = 0;
    if (q.type === "mcq") {
      credit =
        userAnswer.toLowerCase() === q.correctAnswer.trim().toLowerCase() ? 1 : 0;
    } else if (!userAnswer) {
      credit = 0;
    } else if (llmItem && [0, 0.5, 1].includes(Number(llmItem.credit))) {
      credit = Number(llmItem.credit);
    } else {
      const normUser = userAnswer.toLowerCase();
      const normRef = q.correctAnswer.trim().toLowerCase();
      credit =
        normUser === normRef ||
        normRef.includes(normUser) && normUser.length >= 3 ||
        normUser.includes(normRef)
          ? 1
          : 0;
    }

    return {
      id: q.id,
      type: q.type,
      category: q.category,
      question: q.question,
      options: q.options,
      userAnswer: userAnswer || "(No answer)",
      correctAnswer: q.correctAnswer,
      credit,
      isCorrect: credit === 1,
      isPartial: credit === 0.5,
      feedback:
        String(llmItem?.feedback || "").trim() ||
        (credit === 1
          ? "Spot on!"
          : credit === 0.5
          ? "Close! Half credit awarded."
          : "Not quite this time."),
      explanation:
        String(llmItem?.explanation || "").trim() ||
        `The answer is ${q.correctAnswer}.`,
      funFact: String(llmItem?.funFact || "").trim() || "",
    };
  });

  const score = evaluatedResults.reduce((sum, item) => sum + item.credit, 0);

  return {
    hostSummary:
      String(llmData?.hostSummary || "").trim() ||
      `You scored ${score} out of ${questions.length} on ${country}!`,
    results: evaluatedResults,
    score,
    maxScore: questions.length,
    providerUsed: providerUsed || "local-fallback",
    evaluationWarning,
  };
}

async function testLLMConnection() {
  const { parsed, provider } = await callLLMJson({
    systemPrompt: "Return valid JSON only.",
    userPrompt: 'Respond with {"ok": true, "greeting": "Hoot! Ready for trivia!"}',
    temperature: 0.2,
  });
  return { ok: Boolean(parsed?.ok), greeting: parsed?.greeting || "Connected!", provider };
}

module.exports = {
  getConfigStatus,
  updateRuntimeConfig,
  generateQuizWithLLM,
  evaluateQuizWithLLM,
  testLLMConnection,
};
