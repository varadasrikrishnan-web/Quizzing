const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DATA_DIR = path.join(__dirname, "..", "..", "data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, "quiz.db");
const db = new DatabaseSync(DB_PATH);

db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    display_id TEXT NOT NULL,
    total_points INTEGER NOT NULL DEFAULT 0,
    quizzes_completed INTEGER NOT NULL DEFAULT 0,
    total_correct REAL NOT NULL DEFAULT 0,
    total_questions INTEGER NOT NULL DEFAULT 0,
    current_streak INTEGER NOT NULL DEFAULT 0,
    best_streak INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS passport_stamps (
    user_id TEXT NOT NULL,
    country TEXT NOT NULL,
    country_code TEXT NOT NULL,
    times_played INTEGER NOT NULL DEFAULT 0,
    best_score REAL NOT NULL DEFAULT 0,
    best_max_score INTEGER NOT NULL DEFAULT 0,
    first_stamped_at TEXT NOT NULL,
    last_played_at TEXT NOT NULL,
    PRIMARY KEY (user_id, country),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS quizzes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    country TEXT NOT NULL,
    country_code TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    question_count INTEGER NOT NULL,
    questions_json TEXT NOT NULL,
    answers_json TEXT,
    evaluation_json TEXT,
    score REAL DEFAULT 0,
    max_score INTEGER NOT NULL,
    points_awarded INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'in_progress',
    provider_used TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS asked_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    country TEXT NOT NULL,
    question_text TEXT NOT NULL,
    category TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_asked_user_country
    ON asked_questions(user_id, country);

  CREATE INDEX IF NOT EXISTS idx_quizzes_user
    ON quizzes(user_id, created_at DESC);
`);

const RANKS = [
  { minPoints: 0, title: "Curious Tourist", badge: "🎒", nextAt: 500 },
  { minPoints: 500, title: "Daytripper", badge: "🧭", nextAt: 1500 },
  { minPoints: 1500, title: "World Traveler", badge: "✈️", nextAt: 3500 },
  { minPoints: 3500, title: "Cultural Attaché", badge: "🏛️", nextAt: 7000 },
  { minPoints: 7000, title: "Grand Cartographer", badge: "🗺️", nextAt: 12000 },
  { minPoints: 12000, title: "Oracle of Everything", badge: "👑", nextAt: null },
];

function getRankInfo(points) {
  let current = RANKS[0];
  for (const rank of RANKS) {
    if (points >= rank.minPoints) {
      current = rank;
    }
  }
  return current;
}

function normalizeUserId(rawId) {
  return String(rawId || "").trim().toLowerCase();
}

function validateUserId(rawId) {
  const trimmed = String(rawId || "").trim();
  if (trimmed.length < 2 || trimmed.length > 28) {
    return { valid: false, error: "User ID must be between 2 and 28 characters." };
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return {
      valid: false,
      error: "User ID can only contain letters, numbers, underscores (_), and hyphens (-).",
    };
  }
  return { valid: true, displayId: trimmed, normalized: trimmed.toLowerCase() };
}

function loginOrCreateUser(rawId) {
  const check = validateUserId(rawId);
  if (!check.valid) {
    return { error: check.error };
  }
  const now = new Date().toISOString();
  const existing = db
    .prepare("SELECT * FROM users WHERE user_id = ?")
    .get(check.normalized);

  if (existing) {
    db.prepare("UPDATE users SET last_active_at = ? WHERE user_id = ?").run(
      now,
      check.normalized
    );
    const profile = getUserProfile(check.normalized);
    return { isNew: false, user: profile };
  }

  db.prepare(
    `INSERT INTO users (
      user_id, display_id, total_points, quizzes_completed,
      total_correct, total_questions, current_streak, best_streak,
      created_at, last_active_at
    ) VALUES (?, ?, 0, 0, 0, 0, 0, 0, ?, ?)`
  ).run(check.normalized, check.displayId, now, now);

  const profile = getUserProfile(check.normalized);
  return { isNew: true, user: profile };
}

function getUserProfile(rawId) {
  const userId = normalizeUserId(rawId);
  const user = db.prepare("SELECT * FROM users WHERE user_id = ?").get(userId);
  if (!user) return null;

  const stamps = db
    .prepare(
      `SELECT country, country_code, times_played, best_score, best_max_score, first_stamped_at, last_played_at
       FROM passport_stamps
       WHERE user_id = ?
       ORDER BY last_played_at DESC`
    )
    .all(userId);

  const accuracy =
    user.total_questions > 0
      ? Math.round((user.total_correct / user.total_questions) * 100)
      : 0;

  return {
    userId: user.user_id,
    displayId: user.display_id,
    totalPoints: user.total_points,
    quizzesCompleted: user.quizzes_completed,
    totalCorrect: user.total_correct,
    totalQuestions: user.total_questions,
    accuracy,
    currentStreak: user.current_streak,
    bestStreak: user.best_streak,
    countriesCount: stamps.length,
    rank: getRankInfo(user.total_points),
    stamps,
    createdAt: user.created_at,
    lastActiveAt: user.last_active_at,
  };
}

function getPreviouslyAskedQuestions(rawId, country, limit = 40) {
  const userId = normalizeUserId(rawId);
  return db
    .prepare(
      `SELECT question_text, category
       FROM asked_questions
       WHERE user_id = ? AND country = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(userId, country, limit);
}

function hasCountryStamp(rawId, country) {
  const userId = normalizeUserId(rawId);
  const row = db
    .prepare(
      "SELECT 1 FROM passport_stamps WHERE user_id = ? AND country = ?"
    )
    .get(userId, country);
  return Boolean(row);
}

function saveNewQuiz({
  quizId,
  userId,
  country,
  countryCode,
  difficulty,
  questions,
  providerUsed,
}) {
  const normalized = normalizeUserId(userId);
  const now = new Date().toISOString();

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO quizzes (
        id, user_id, country, country_code, difficulty,
        question_count, questions_json, max_score, status,
        provider_used, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, ?)`
    ).run(
      quizId,
      normalized,
      country,
      countryCode,
      difficulty,
      questions.length,
      JSON.stringify(questions),
      questions.length,
      providerUsed,
      now
    );

    const insertAsked = db.prepare(
      `INSERT INTO asked_questions (user_id, country, question_text, category, created_at)
       VALUES (?, ?, ?, ?, ?)`
    );

    for (const q of questions) {
      insertAsked.run(normalized, country, q.question, q.category || "General", now);
    }

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function getQuizById(quizId) {
  return db.prepare("SELECT * FROM quizzes WHERE id = ?").get(quizId) || null;
}

function completeQuiz({
  quizId,
  answers,
  evaluation,
  score,
  maxScore,
  pointsAwarded,
  newCountryStamp,
}) {
  const quiz = getQuizById(quizId);
  if (!quiz) return null;

  const user = db
    .prepare("SELECT * FROM users WHERE user_id = ?")
    .get(quiz.user_id);
  if (!user) return null;

  const now = new Date().toISOString();
  const ratio = maxScore > 0 ? score / maxScore : 0;
  const nextStreak = ratio >= 0.6 ? user.current_streak + 1 : 0;
  const bestStreak = Math.max(user.best_streak, nextStreak);

  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE quizzes
       SET answers_json = ?,
           evaluation_json = ?,
           score = ?,
           points_awarded = ?,
           status = 'completed',
           completed_at = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(answers),
      JSON.stringify(evaluation),
      score,
      pointsAwarded,
      now,
      quizId
    );

    db.prepare(
      `UPDATE users
       SET total_points = total_points + ?,
           quizzes_completed = quizzes_completed + 1,
           total_correct = total_correct + ?,
           total_questions = total_questions + ?,
           current_streak = ?,
           best_streak = ?,
           last_active_at = ?
       WHERE user_id = ?`
    ).run(
      pointsAwarded,
      score,
      maxScore,
      nextStreak,
      bestStreak,
      now,
      quiz.user_id
    );

    if (newCountryStamp) {
      db.prepare(
        `INSERT INTO passport_stamps (
          user_id, country, country_code, times_played,
          best_score, best_max_score, first_stamped_at, last_played_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?)`
      ).run(
        quiz.user_id,
        quiz.country,
        quiz.country_code,
        score,
        maxScore,
        now,
        now
      );
    } else {
      db.prepare(
        `UPDATE passport_stamps
         SET times_played = times_played + 1,
             best_score = CASE WHEN ? > best_score THEN ? ELSE best_score END,
             best_max_score = CASE WHEN ? > best_score THEN ? ELSE best_max_score END,
             last_played_at = ?
         WHERE user_id = ? AND country = ?`
      ).run(score, score, score, maxScore, now, quiz.user_id, quiz.country);
    }

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return getUserProfile(quiz.user_id);
}

function getQuizHistory(rawId, limit = 20) {
  const userId = normalizeUserId(rawId);
  const rows = db
    .prepare(
      `SELECT id, country, country_code, difficulty, question_count,
              score, max_score, points_awarded, status, provider_used,
              created_at, completed_at
       FROM quizzes
       WHERE user_id = ? AND status = 'completed'
       ORDER BY completed_at DESC
       LIMIT ?`
    )
    .all(userId, limit);

  return rows;
}

function getLeaderboard(limit = 15) {
  const rows = db
    .prepare(
      `SELECT u.user_id, u.display_id, u.total_points, u.quizzes_completed,
              u.total_correct, u.total_questions, u.best_streak,
              COUNT(p.country) AS countries_count
       FROM users u
       LEFT JOIN passport_stamps p ON p.user_id = u.user_id
       GROUP BY u.user_id
       ORDER BY u.total_points DESC, u.quizzes_completed DESC, u.created_at ASC
       LIMIT ?`
    )
    .all(limit);

  return rows.map((row, idx) => ({
    position: idx + 1,
    userId: row.user_id,
    displayId: row.display_id,
    totalPoints: row.total_points,
    quizzesCompleted: row.quizzes_completed,
    accuracy:
      row.total_questions > 0
        ? Math.round((row.total_correct / row.total_questions) * 100)
        : 0,
    bestStreak: row.best_streak,
    countriesCount: row.countries_count,
    rank: getRankInfo(row.total_points),
  }));
}

module.exports = {
  db,
  getRankInfo,
  validateUserId,
  loginOrCreateUser,
  getUserProfile,
  getPreviouslyAskedQuestions,
  hasCountryStamp,
  saveNewQuiz,
  getQuizById,
  completeQuiz,
  getQuizHistory,
  getLeaderboard,
};
