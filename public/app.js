const state = {
  user: null,
  history: [],
  countries: [],
  popularCodes: [],
  selectedCountry: null,
  regionFilter: "All",
  searchQuery: "",
  difficulty: "globetrotter",
  llmStatus: null,
  activeQuiz: null,
  currentQuestionIdx: 0,
  answers: {},
  lastResult: null,
  currentView: "login",
};

const STORAGE_CURRENT_USER = "ykg_current_user";
const STORAGE_RECENT_USERS = "ykg_recent_users";

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.code = data.code;
    throw err;
  }
  return data;
}

function showToast(message, type = "info") {
  const box = $("toast-box");
  box.textContent = message;
  box.className = `toast ${type}`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    box.classList.add("hidden");
  }, 5000);
}

function setView(viewName) {
  state.currentView = viewName;
  const views = ["login", "play", "loading", "quiz", "results", "passport", "leaderboard"];
  for (const name of views) {
    $(`view-${name}`).classList.toggle("hidden", name !== viewName);
  }

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  if (viewName === "passport" && state.user) {
    refreshProfile().then(renderPassportView);
  }
  if (viewName === "leaderboard") {
    loadLeaderboard();
  }
}

function saveRecentUser(displayId) {
  const recent = getRecentUsers().filter(
    (id) => id.toLowerCase() !== displayId.toLowerCase()
  );
  recent.unshift(displayId);
  localStorage.setItem(STORAGE_RECENT_USERS, JSON.stringify(recent.slice(0, 5)));
}

function getRecentUsers() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_RECENT_USERS) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function renderRecentUsers() {
  const recent = getRecentUsers();
  const wrap = $("recent-users-wrap");
  const list = $("recent-users-list");
  if (recent.length === 0) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  list.innerHTML = recent
    .map(
      (id) =>
        `<button type="button" class="chip recent-user-chip" data-id="${escapeHtml(
          id
        )}">@${escapeHtml(id)}</button>`
    )
    .join("");

  list.querySelectorAll(".recent-user-chip").forEach((btn) => {
    btn.addEventListener("click", () => loginWithUserId(btn.dataset.id));
  });
}

async function refreshConfigStatus() {
  try {
    const status = await api("/api/config");
    state.llmStatus = status;
    const dot = $("llm-dot");
    const label = $("llm-status-label");
    const inlineWarn = $("llm-warning-inline");

    if (status.configured) {
      dot.className = "status-dot ok";
      label.textContent = `LLM: ${status.provider.toUpperCase()}`;
      inlineWarn.classList.add("hidden");
    } else {
      dot.className = "status-dot warn";
      label.textContent = "Setup LLM Key";
      inlineWarn.classList.remove("hidden");
    }

    $("cfg-provider").value = status.provider;
    $("cfg-model").value = status.model || "";
    $("cfg-baseurl").value = status.baseUrl || "";
    $("cfg-existing-hint").textContent = status.maskedKey
      ? `Current saved key for ${status.provider}: ${status.maskedKey}`
      : `No key set yet for ${status.provider}.`;
  } catch {
    // ignore transient startup polling error
  }
}

async function loginWithUserId(rawId) {
  const userId = String(rawId || "").trim();
  if (!userId) return;
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ userId }),
    });
    state.user = data.user;
    localStorage.setItem(STORAGE_CURRENT_USER, data.user.displayId);
    saveRecentUser(data.user.displayId);
    await refreshProfile();
    updateNavUserUI();
    renderDashboard();
    renderCountriesGrid();
    setView("play");
    showToast(
      data.isNew
        ? `Welcome aboard, @${data.user.displayId}! Your traveler passport is ready.`
        : `Welcome back, @${data.user.displayId}! (${data.user.totalPoints.toLocaleString()} pts)`,
      "success"
    );
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function refreshProfile() {
  if (!state.user) return;
  const data = await api(`/api/users/${encodeURIComponent(state.user.userId)}`);
  state.user = data.user;
  state.history = data.history || [];
  updateNavUserUI();
}

function updateNavUserUI() {
  const loggedIn = Boolean(state.user);
  $("main-nav").classList.toggle("hidden", !loggedIn);
  $("user-pill").classList.toggle("hidden", !loggedIn);
  if (!loggedIn) return;

  $("nav-rank-badge").textContent = state.user.rank.badge;
  $("nav-user-id").textContent = `@${state.user.displayId}`;
  $("nav-user-points").textContent = `${state.user.totalPoints.toLocaleString()} pts`;
}

function renderDashboard() {
  if (!state.user) return;
  const u = state.user;
  $("dash-rank-pill").textContent = `${u.rank.badge} ${u.rank.title}`;
  $("dash-user-id").textContent = `@${u.displayId}`;
  $("stat-points").textContent = u.totalPoints.toLocaleString();
  $("stat-stamps").textContent = u.countriesCount;
  $("stat-quizzes").textContent = u.quizzesCompleted;
  $("stat-streak").textContent = `${u.currentStreak} 🔥`;
  $("stat-accuracy").textContent = `Accuracy: ${u.accuracy}%`;

  const rank = u.rank;
  if (rank.nextAt) {
    const span = rank.nextAt - rank.minPoints;
    const progress = Math.min(
      100,
      Math.max(0, Math.round(((u.totalPoints - rank.minPoints) / span) * 100))
    );
    $("rank-progress-text").textContent = `${u.totalPoints.toLocaleString()} / ${rank.nextAt.toLocaleString()} pts to next rank`;
    $("rank-progress-bar").style.width = `${progress}%`;
  } else {
    $("rank-progress-text").textContent = `Max Rank Achieved! ${u.totalPoints.toLocaleString()} pts`;
    $("rank-progress-bar").style.width = "100%";
  }
}

function getStampedSet() {
  if (!state.user?.stamps) return new Set();
  return new Set(state.user.stamps.map((s) => s.country));
}

function renderPopularChips() {
  const wrap = $("popular-countries");
  const popular = state.countries.filter((c) =>
    state.popularCodes.includes(c.code)
  );
  wrap.innerHTML = popular
    .map(
      (c) =>
        `<button type="button" class="chip popular-chip" data-name="${escapeHtml(
          c.name
        )}">${c.flag} ${escapeHtml(c.name)}</button>`
    )
    .join("");

  wrap.querySelectorAll(".popular-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = state.countries.find((c) => c.name === btn.dataset.name);
      if (target) selectCountry(target);
    });
  });
}

function renderCountriesGrid() {
  const grid = $("countries-grid");
  const stamped = getStampedSet();
  const query = state.searchQuery.trim().toLowerCase();

  const filtered = state.countries.filter((c) => {
    const matchRegion =
      state.regionFilter === "All" || c.region === state.regionFilter;
    const matchQuery =
      !query ||
      c.name.toLowerCase().includes(query) ||
      c.code.toLowerCase().includes(query) ||
      c.region.toLowerCase().includes(query);
    return matchRegion && matchQuery;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<p class="muted">No countries match "${escapeHtml(
      state.searchQuery
    )}".</p>`;
    return;
  }

  grid.innerHTML = filtered
    .map((c) => {
      const isSelected = state.selectedCountry?.name === c.name;
      const isStamped = stamped.has(c.name);
      return `
        <button
          type="button"
          class="country-item ${isSelected ? "selected" : ""}"
          data-country="${escapeHtml(c.name)}"
          role="option"
          aria-selected="${isSelected}"
        >
          <div class="country-item-top">
            <span class="code-badge">${escapeHtml(c.code)}</span>
            ${
              isStamped
                ? '<span class="stamp-mini">✓ Stamped</span>'
                : `<span class="country-region">${escapeHtml(c.flag)}</span>`
            }
          </div>
          <span class="country-name">${escapeHtml(c.name)}</span>
          <span class="country-region">${escapeHtml(c.region)}</span>
        </button>
      `;
    })
    .join("");

  grid.querySelectorAll(".country-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = state.countries.find((c) => c.name === btn.dataset.country);
      if (found) selectCountry(found);
    });
  });
}

function selectCountry(country) {
  state.selectedCountry = country;
  const stamped = getStampedSet();
  const stampInfo = state.user?.stamps?.find((s) => s.country === country.name);
  const box = $("selected-country-box");
  box.className = "selected-country-box active";

  box.innerHTML = `
    <div class="selected-country-head">
      <div class="selected-flag-badge">${escapeHtml(country.flag)}</div>
      <div>
        <strong style="font-size:1.15rem;display:block;">${escapeHtml(country.name)}</strong>
        <span class="muted">${escapeHtml(country.region)} • Code ${escapeHtml(country.code)}</span>
      </div>
    </div>
    <p style="margin:0.75rem 0 0;font-size:0.86rem;font-weight:700;">
      ${
        stamped.has(country.name)
          ? `🛂 Already stamped (Played ${stampInfo.times_played}x • Best: ${stampInfo.best_score}/${stampInfo.best_max_score}). You'll get brand-new questions!`
          : `✨ Unvisited destination! Score at least 1 point to earn your ${escapeHtml(country.name)} Passport Stamp (+50 bonus pts).`
      }
    </p>
  `;

  $("start-quiz-btn").disabled = false;
  renderCountriesGrid();
}

function spinTheGlobe() {
  if (state.countries.length === 0) return;
  const btn = $("spin-globe-btn");
  btn.disabled = true;
  let ticks = 0;
  const timer = setInterval(() => {
    const random =
      state.countries[Math.floor(Math.random() * state.countries.length)];
    selectCountry(random);
    ticks += 1;
    if (ticks >= 10) {
      clearInterval(timer);
      btn.disabled = false;
      showToast(`Destination locked: ${random.flag} ${random.name}!`, "info");
    }
  }, 75);
}

async function startQuizForCountry(countryOverride = null) {
  const target = countryOverride || state.selectedCountry;
  if (!target || !state.user) return;
  state.selectedCountry = target;

  const count = Number($("question-count").value) || 5;
  const questionStyle = $("question-style").value || "mixed";

  $("loading-title").textContent = `Flying to ${target.flag} ${target.name}...`;
  $("loading-subtitle").textContent =
    "Professor Hoot is asking the LLM to craft brand-new General Knowledge questions you haven't seen before.";
  setView("loading");

  try {
    const quiz = await api("/api/quiz/generate", {
      method: "POST",
      body: JSON.stringify({
        userId: state.user.userId,
        country: target.name,
        difficulty: state.difficulty,
        count,
        questionStyle,
      }),
    });

    state.activeQuiz = quiz;
    state.currentQuestionIdx = 0;
    state.answers = {};
    renderActiveQuiz();
    setView("quiz");
  } catch (err) {
    setView("play");
    showToast(err.message, "error");
    if (err.code === "LLM_NOT_CONFIGURED") {
      openConfigModal();
    }
  }
}

function renderActiveQuiz() {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  const q = quiz.questions[state.currentQuestionIdx];
  const total = quiz.questions.length;

  $("quiz-country-badge").textContent = `${quiz.country.flag} ${quiz.country.name}`;
  $("quiz-difficulty-badge").textContent = quiz.difficulty;
  $("quiz-provider-badge").textContent = `Generated by ${quiz.providerUsed}`;
  $("quiz-country-intro").textContent = quiz.countryIntro;
  $("quiz-progress-text").textContent = `Question ${
    state.currentQuestionIdx + 1
  } of ${total}`;
  $("quiz-progress-fill").style.width = `${
    ((state.currentQuestionIdx + 1) / total) * 100
  }%`;

  $("q-category-pill").textContent = q.category;
  $("q-type-pill").textContent =
    q.type === "short" ? "✍️ Short Answer (LLM Graded)" : "🔘 Multiple Choice";
  $("q-text").textContent = q.question;

  const mcqGrid = $("q-mcq-options");
  const shortWrap = $("q-short-wrap");

  if (q.type === "mcq") {
    mcqGrid.classList.remove("hidden");
    shortWrap.classList.add("hidden");
    const letters = ["A", "B", "C", "D"];
    mcqGrid.innerHTML = q.options
      .map((opt, idx) => {
        const selected = state.answers[q.id] === opt;
        return `
          <button
            type="button"
            class="option-btn ${selected ? "selected" : ""}"
            data-opt="${escapeHtml(opt)}"
          >
            <span class="option-letter">${letters[idx] || idx + 1}</span>
            <span>${escapeHtml(opt)}</span>
          </button>
        `;
      })
      .join("");

    mcqGrid.querySelectorAll(".option-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.answers[q.id] = btn.dataset.opt;
        renderActiveQuiz();
      });
    });
  } else {
    mcqGrid.classList.add("hidden");
    shortWrap.classList.remove("hidden");
    const input = $("q-short-input");
    input.value = state.answers[q.id] || "";
    input.oninput = (e) => {
      state.answers[q.id] = e.target.value;
      renderQuestionDots();
    };

    const hintBtn = $("q-hint-btn");
    const hintText = $("q-hint-text");
    hintText.classList.add("hidden");
    if (q.hint) {
      hintBtn.classList.remove("hidden");
      hintText.textContent = q.hint;
      hintBtn.onclick = () => hintText.classList.toggle("hidden");
    } else {
      hintBtn.classList.add("hidden");
    }
  }

  $("prev-q-btn").disabled = state.currentQuestionIdx === 0;
  const isLast = state.currentQuestionIdx === total - 1;
  $("next-q-btn").classList.toggle("hidden", isLast);
  $("submit-quiz-btn").classList.toggle("hidden", !isLast);

  renderQuestionDots();
}

function renderQuestionDots() {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  const dotsWrap = $("question-dots");
  dotsWrap.innerHTML = quiz.questions
    .map((q, idx) => {
      const answered = Boolean(String(state.answers[q.id] || "").trim());
      const active = idx === state.currentQuestionIdx;
      return `
        <button
          type="button"
          class="q-dot ${answered ? "answered" : ""} ${active ? "active" : ""}"
          data-idx="${idx}"
          title="Question ${idx + 1}"
        >${idx + 1}</button>
      `;
    })
    .join("");

  dotsWrap.querySelectorAll(".q-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      state.currentQuestionIdx = Number(dot.dataset.idx);
      renderActiveQuiz();
    });
  });
}

async function submitQuiz() {
  const quiz = state.activeQuiz;
  if (!quiz || !state.user) return;

  const unanswered = quiz.questions.filter(
    (q) => !String(state.answers[q.id] || "").trim()
  ).length;
  if (unanswered > 0) {
    const proceed = window.confirm(
      `You still have ${unanswered} unanswered question(s). Submit anyway for LLM grading?`
    );
    if (!proceed) return;
  }

  $("loading-title").textContent = "Professor Hoot is grading your quiz...";
  $("loading-subtitle").textContent =
    "The LLM evaluator is reviewing your answers, awarding points, and preparing fun facts.";
  setView("loading");

  try {
    const result = await api(`/api/quiz/${encodeURIComponent(quiz.quizId)}/submit`, {
      method: "POST",
      body: JSON.stringify({
        userId: state.user.userId,
        answers: state.answers,
      }),
    });

    state.lastResult = result;
    state.user = result.user;
    updateNavUserUI();
    renderDashboard();
    renderCountriesGrid();
    renderResults();
    setView("results");

    if (result.evaluation.score / result.evaluation.maxScore >= 0.6) {
      launchConfetti();
    }
  } catch (err) {
    setView("quiz");
    showToast(err.message, "error");
  }
}

function renderResults() {
  const res = state.lastResult;
  if (!res) return;
  const ev = res.evaluation;
  const pb = res.pointsBreakdown;
  const countryObj = state.countries.find((c) => c.name === res.country);
  const flag = countryObj ? countryObj.flag : "🌍";

  $("res-country-pill").textContent = `${flag} ${res.country}`;
  $("res-new-stamp-pill").classList.toggle("hidden", !res.earnedNewStamp);
  $("res-score-headline").textContent = `You scored ${ev.score} / ${ev.maxScore}!`;
  $("res-total-points").textContent = `+${res.totalPointsAwarded.toLocaleString()} pts`;
  $("res-host-summary").textContent = ev.hostSummary;

  const chips = [
    `Answers: +${pb.answerPoints} (${pb.multiplier}x)`,
    pb.perfectBonus > 0 ? `Perfect Quiz: +${pb.perfectBonus}` : null,
    pb.passportBonus > 0 ? `New Stamp: +${pb.passportBonus}` : null,
    pb.streakBonus > 0 ? `Streak Bonus: +${pb.streakBonus}` : null,
    `Graded via ${ev.providerUsed}`,
  ].filter(Boolean);

  $("res-points-breakdown").innerHTML = chips
    .map((c) => `<span class="breakdown-chip">${escapeHtml(c)}</span>`)
    .join("");

  $("res-review-list").innerHTML = ev.results
    .map((item, idx) => {
      const cls = item.isCorrect ? "correct" : item.isPartial ? "partial" : "wrong";
      const label = item.isCorrect
        ? "✅ Correct (+1)"
        : item.isPartial
        ? "✨ Partial Credit (+0.5)"
        : "❌ Missed (0)";
      return `
        <article class="review-item ${cls}">
          <div class="review-top">
            <span class="category-pill">Q${idx + 1} • ${escapeHtml(item.category)}</span>
            <span class="result-badge ${cls}">${label}</span>
          </div>
          <h4>${escapeHtml(item.question)}</h4>
          <div class="review-answers">
            <span><strong>Your answer:</strong> ${escapeHtml(item.userAnswer)}</span>
            <span><strong>Correct answer:</strong> ${escapeHtml(item.correctAnswer)}</span>
          </div>
          <p><strong>LLM Feedback:</strong> ${escapeHtml(item.feedback)} ${escapeHtml(
            item.explanation
          )}</p>
          ${
            item.funFact
              ? `<div class="fun-fact-box">💡 <strong>Fun Fact:</strong> ${escapeHtml(
                  item.funFact
                )}</div>`
              : ""
          }
        </article>
      `;
    })
    .join("");
}

function renderPassportView() {
  if (!state.user) return;
  const stamps = state.user.stamps || [];
  const stampsGrid = $("stamps-grid");

  if (stamps.length === 0) {
    stampsGrid.innerHTML = `<p class="muted">No passport stamps yet — pick any country and score at least 1 point to earn your first stamp!</p>`;
  } else {
    stampsGrid.innerHTML = stamps
      .map((s) => {
        const c = state.countries.find((x) => x.name === s.country);
        const flag = c ? c.flag : "🏳️";
        return `
          <div class="stamp-card">
            <div class="stamp-seal">VERIFIED • ${escapeHtml(s.country_code)}</div>
            <h4 style="margin-bottom:0.2rem;">${flag} ${escapeHtml(s.country)}</h4>
            <p class="muted" style="margin:0;font-size:0.84rem;">
              Played ${s.times_played}x • Best: ${s.best_score}/${s.best_max_score}
            </p>
          </div>
        `;
      })
      .join("");
  }

  const historyWrap = $("history-table-wrap");
  if (!state.history || state.history.length === 0) {
    historyWrap.innerHTML = `<p class="muted">You haven't completed any quizzes yet.</p>`;
    return;
  }

  historyWrap.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>Country</th>
          <th>Difficulty</th>
          <th>Score</th>
          <th>Points Awarded</th>
          <th>LLM</th>
          <th>Completed</th>
        </tr>
      </thead>
      <tbody>
        ${state.history
          .map((row) => {
            const c = state.countries.find((x) => x.name === row.country);
            const flag = c ? c.flag : "🌍";
            const dateStr = row.completed_at
              ? new Date(row.completed_at).toLocaleString()
              : "";
            return `
              <tr>
                <td><strong>${flag} ${escapeHtml(row.country)}</strong></td>
                <td style="text-transform:capitalize;">${escapeHtml(row.difficulty)}</td>
                <td>${row.score} / ${row.max_score}</td>
                <td><strong>+${row.points_awarded} pts</strong></td>
                <td>${escapeHtml(row.provider_used || "-")}</td>
                <td class="muted">${escapeHtml(dateStr)}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

async function loadLeaderboard() {
  const wrap = $("leaderboard-wrap");
  wrap.innerHTML = `<p class="muted">Loading leaderboard...</p>`;
  try {
    const data = await api("/api/leaderboard");
    const rows = data.leaderboard || [];
    if (rows.length === 0) {
      wrap.innerHTML = `<p class="muted">No explorers on the board yet — be the first!</p>`;
      return;
    }

    const medals = { 1: "🥇", 2: "🥈", 3: "🥉" };
    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>User ID</th>
            <th>Rank</th>
            <th>Countries</th>
            <th>Quizzes</th>
            <th>Accuracy</th>
            <th>Total Points</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r) => {
              const isMe = state.user && r.userId === state.user.userId;
              return `
                <tr class="${isMe ? "me-row" : ""}">
                  <td><strong>${medals[r.position] || r.position}</strong></td>
                  <td>@${escapeHtml(r.displayId)} ${isMe ? "(You)" : ""}</td>
                  <td>${r.rank.badge} ${escapeHtml(r.rank.title)}</td>
                  <td>${r.countriesCount}</td>
                  <td>${r.quizzesCompleted}</td>
                  <td>${r.accuracy}%</td>
                  <td><strong>${r.totalPoints.toLocaleString()} pts</strong></td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    `;
  } catch (err) {
    wrap.innerHTML = `<p class="muted">Could not load leaderboard: ${escapeHtml(err.message)}</p>`;
  }
}

function openConfigModal() {
  $("cfg-test-result").classList.add("hidden");
  $("cfg-apikey").value = "";
  refreshConfigStatus();
  $("llm-modal").classList.remove("hidden");
}

function closeConfigModal() {
  $("llm-modal").classList.add("hidden");
}

async function saveLLMConfig(shouldTest) {
  const feedback = $("cfg-test-result");
  feedback.className = "cfg-feedback";
  feedback.textContent = shouldTest ? "Testing LLM connection..." : "Saving...";
  feedback.classList.remove("hidden");

  try {
    const res = await api("/api/config", {
      method: "POST",
      body: JSON.stringify({
        provider: $("cfg-provider").value,
        apiKey: $("cfg-apikey").value,
        model: $("cfg-model").value,
        baseUrl: $("cfg-baseurl").value,
        test: shouldTest,
      }),
    });

    await refreshConfigStatus();
    if (shouldTest && res.testResult) {
      feedback.className = "cfg-feedback ok";
      feedback.textContent = `Connected to ${res.testResult.provider}: "${res.testResult.greeting}"`;
    } else {
      feedback.className = "cfg-feedback ok";
      feedback.textContent = "Configuration saved!";
    }
  } catch (err) {
    feedback.className = "cfg-feedback err";
    feedback.textContent = err.message;
  }
}

function launchConfetti() {
  const canvas = $("confetti-canvas");
  const ctx = canvas.getContext("2d");
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const colors = ["#FF5A5F", "#00B4A6", "#FFB800", "#1A1D3B", "#7C3AED"];
  const pieces = Array.from({ length: 85 }, () => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * 140,
    w: 7 + Math.random() * 7,
    h: 5 + Math.random() * 8,
    vx: (Math.random() - 0.5) * 4,
    vy: 3 + Math.random() * 4.5,
    rot: Math.random() * Math.PI * 2,
    vrot: (Math.random() - 0.5) * 0.2,
    color: colors[Math.floor(Math.random() * colors.length)],
  }));

  let frames = 0;
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of pieces) {
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vrot;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    frames += 1;
    if (frames < 130) {
      requestAnimationFrame(tick);
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }
  requestAnimationFrame(tick);
}

function wireEvents() {
  $("login-form").addEventListener("submit", (e) => {
    e.preventDefault();
    loginWithUserId($("user-id-input").value);
  });

  $("logout-btn").addEventListener("click", () => {
    state.user = null;
    state.activeQuiz = null;
    localStorage.removeItem(STORAGE_CURRENT_USER);
    updateNavUserUI();
    renderRecentUsers();
    setView("login");
  });

  $("brand-home-btn").addEventListener("click", () => {
    if (state.user) setView("play");
    else setView("login");
  });

  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  });

  $("country-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderCountriesGrid();
  });

  $("region-filters").querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.regionFilter = btn.dataset.region;
      $("region-filters")
        .querySelectorAll(".chip")
        .forEach((b) => b.classList.toggle("active", b === btn));
      renderCountriesGrid();
    });
  });

  $("difficulty-selector").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.difficulty = btn.dataset.val;
      $("difficulty-selector")
        .querySelectorAll(".seg-btn")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  $("spin-globe-btn").addEventListener("click", spinTheGlobe);
  $("start-quiz-btn").addEventListener("click", () => startQuizForCountry());

  $("prev-q-btn").addEventListener("click", () => {
    if (state.currentQuestionIdx > 0) {
      state.currentQuestionIdx -= 1;
      renderActiveQuiz();
    }
  });

  $("next-q-btn").addEventListener("click", () => {
    if (
      state.activeQuiz &&
      state.currentQuestionIdx < state.activeQuiz.questions.length - 1
    ) {
      state.currentQuestionIdx += 1;
      renderActiveQuiz();
    }
  });

  $("submit-quiz-btn").addEventListener("click", submitQuiz);

  $("replay-same-btn").addEventListener("click", () => {
    if (state.lastResult) {
      const c = state.countries.find((x) => x.name === state.lastResult.country);
      if (c) startQuizForCountry(c);
    }
  });

  $("pick-another-btn").addEventListener("click", () => setView("play"));
  $("view-passport-btn").addEventListener("click", () => setView("passport"));
  $("passport-play-btn").addEventListener("click", () => setView("play"));
  $("refresh-lb-btn").addEventListener("click", loadLeaderboard);

  $("llm-config-btn").addEventListener("click", openConfigModal);
  $("inline-setup-btn").addEventListener("click", openConfigModal);
  $("close-modal-btn").addEventListener("click", closeConfigModal);
  $("llm-modal").addEventListener("click", (e) => {
    if (e.target === $("llm-modal")) closeConfigModal();
  });

  $("llm-config-form").addEventListener("submit", (e) => {
    e.preventDefault();
    saveLLMConfig(false);
  });
  $("cfg-test-btn").addEventListener("click", () => saveLLMConfig(true));
}

async function init() {
  wireEvents();
  renderRecentUsers();

  const [countryData] = await Promise.all([
    api("/api/countries"),
    refreshConfigStatus(),
  ]);
  state.countries = countryData.countries;
  state.popularCodes = countryData.popularCodes;
  renderPopularChips();
  renderCountriesGrid();

  const savedId = localStorage.getItem(STORAGE_CURRENT_USER);
  if (savedId) {
    await loginWithUserId(savedId);
  } else {
    setView("login");
  }
}

init();
