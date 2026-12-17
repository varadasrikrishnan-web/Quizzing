require("dotenv").config();

const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");

const { COUNTRIES, POPULAR_CODES, findCountry } = require("./src/data/countries");
const {
  loginOrCreateUser,
  getUserProfile,
  getPreviouslyAskedQuestions,
  hasCountryStamp,
  saveNewQuiz,
  getQuizById,
  completeQuiz,
  getQuizHistory,
  getLeaderboard,
} = require("./src/db/database");
const {
  getConfigStatus,
  updateRuntimeConfig,
  generateQuizWithLLM,
  evaluateQuizWithLLM,
  testLLMConnection,
} = require("./src/services/llm");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const DIFFICULTY_MULTIPLIERS = {
  explorer: 1.0,
  globetrotter: 1.25,
  mastermind: 1.5,
};

function calculatePointsBreakdown({ score, maxScore, difficulty, isNewStamp, currentStreak }) {
  const multiplier = DIFFICULTY_MULTIPLIERS[difficulty] || 1.0;
  const answerPoints = Math.round(score * 100 * multiplier);
  const perfectBonus = maxScore > 0 && score === maxScore ? 75 : 0;
  const passportBonus = isNewStamp && score > 0 ? 50 : 0;
  const ratio = maxScore > 0 ? score / maxScore : 0;
  const streakBonus = ratio >= 0.6 ? Math.min((currentStreak + 1) * 15, 75) : 0;
  const totalAwarded = answerPoints + perfectBonus + passportBonus + streakBonus;

  return {
    answerPoints,
    perfectBonus,
    passportBonus,
    streakBonus,
    multiplier,
    totalAwarded,
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, llm: getConfigStatus() });
});

app.get("/api/config", (_req, res) => {
  res.json(getConfigStatus());
});

app.post("/api/config", async (req, res) => {
  try {
    const { provider, apiKey, model, baseUrl, test } = req.body || {};
    const status = updateRuntimeConfig({ provider, apiKey, model, baseUrl });
    if (test) {
      const testResult = await testLLMConnection();
      return res.json({ status, testResult });
    }
    return res.json({ status });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Failed to update LLM configuration." });
  }
});

app.post("/api/auth/login", (req, res) => {
  const { userId } = req.body || {};
  const result = loginOrCreateUser(userId);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  return res.json(result);
});

app.get("/api/users/:userId", (req, res) => {
  const user = getUserProfile(req.params.userId);
  if (!user) {
    return res.status(404).json({ error: "User ID not found." });
  }
  const history = getQuizHistory(req.params.userId, 20);
  return res.json({ user, history });
});

app.get("/api/countries", (_req, res) => {
  res.json({ countries: COUNTRIES, popularCodes: POPULAR_CODES });
});

app.get("/api/leaderboard", (_req, res) => {
  res.json({ leaderboard: getLeaderboard(20) });
});

app.post("/api/quiz/generate", async (req, res) => {
  try {
    const {
      userId,
      country,
      difficulty = "globetrotter",
      count = 5,
      questionStyle = "mixed",
    } = req.body || {};

    const user = getUserProfile(userId);
    if (!user) {
      return res.status(401).json({ error: "Please log in with a valid User ID first." });
    }

    const countryObj = findCountry(country);
    if (!countryObj) {
      return res.status(400).json({ error: "Please select a valid country from the list." });
    }

    const validDifficulty = ["explorer", "globetrotter", "mastermind"].includes(difficulty)
      ? difficulty
      : "globetrotter";

    const previouslyAsked = getPreviouslyAskedQuestions(
      user.userId,
      countryObj.name,
      40
    );

    const generated = await generateQuizWithLLM({
      country: countryObj.name,
      difficulty: validDifficulty,
      count,
      questionStyle,
      previouslyAsked,
    });

    const quizId = crypto.randomUUID();
    saveNewQuiz({
      quizId,
      userId: user.userId,
      country: countryObj.name,
      countryCode: countryObj.code,
      difficulty: validDifficulty,
      questions: generated.questions,
      providerUsed: generated.providerUsed,
    });

    const hasStampAlready = hasCountryStamp(user.userId, countryObj.name);

    const clientQuestions = generated.questions.map((q) => ({
      id: q.id,
      type: q.type,
      category: q.category,
      question: q.question,
      options: q.options,
      hint: q.hint,
    }));

    return res.json({
      quizId,
      country: countryObj,
      countryIntro: generated.countryIntro,
      difficulty: validDifficulty,
      providerUsed: generated.providerUsed,
      hasStampAlready,
      previouslyAskedCount: previouslyAsked.length,
      questions: clientQuestions,
    });
  } catch (err) {
    const statusCode = err.code === "LLM_NOT_CONFIGURED" ? 400 : 500;
    return res.status(statusCode).json({
      error: err.message || "Could not generate quiz right now.",
      code: err.code || "QUIZ_GENERATION_FAILED",
    });
  }
});

app.post("/api/quiz/:quizId/submit", async (req, res) => {
  try {
    const { quizId } = req.params;
    const { userId, answers } = req.body || {};

    const user = getUserProfile(userId);
    if (!user) {
      return res.status(401).json({ error: "Invalid user session." });
    }

    const quiz = getQuizById(quizId);
    if (!quiz) {
      return res.status(404).json({ error: "Quiz not found." });
    }
    if (quiz.user_id !== user.userId) {
      return res.status(403).json({ error: "This quiz belongs to a different User ID." });
    }
    if (quiz.status === "completed") {
      return res.status(409).json({ error: "This quiz has already been submitted." });
    }

    const questions = JSON.parse(quiz.questions_json);
    const evaluation = await evaluateQuizWithLLM({
      country: quiz.country,
      difficulty: quiz.difficulty,
      questions,
      userAnswers: answers || {},
    });

    const isNewStamp = !hasCountryStamp(user.userId, quiz.country);
    const pointsBreakdown = calculatePointsBreakdown({
      score: evaluation.score,
      maxScore: evaluation.maxScore,
      difficulty: quiz.difficulty,
      isNewStamp,
      currentStreak: user.currentStreak,
    });

    const updatedUser = completeQuiz({
      quizId,
      answers: answers || {},
      evaluation,
      score: evaluation.score,
      maxScore: evaluation.maxScore,
      pointsAwarded: pointsBreakdown.totalAwarded,
      newCountryStamp: isNewStamp && evaluation.score > 0,
    });

    return res.json({
      quizId,
      country: quiz.country,
      countryCode: quiz.country_code,
      difficulty: quiz.difficulty,
      evaluation,
      pointsBreakdown,
      totalPointsAwarded: pointsBreakdown.totalAwarded,
      earnedNewStamp: isNewStamp && evaluation.score > 0,
      user: updatedUser,
    });
  } catch (err) {
    return res.status(500).json({
      error: err.message || "Failed to evaluate quiz submission.",
    });
  }
});

app.use((req, res) => {
  if (req.method !== "GET" || req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "API route not found." });
  }
  return res.sendFile(path.join(__dirname, "public", "index.html"));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`You know, Generally running at http://localhost:${PORT}`);
  });
}

module.exports = app;
