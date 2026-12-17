# You know, Generally 🌍

A full-stack General Knowledge trivia web application powered by an LLM API for both **quiz generation** and **quiz evaluation**.

## Features
- **Passwordless Unique User ID Login**: Enter any unique User ID (no password required) to create a profile or resume your existing score, streak, and travel passport.
- **195 Countries + Spin the Globe**: Pick any country (or revisit the same country!) with search, region filters, popular quick-picks, and a random destination spinner.
- **Fresh Questions Every Round**: Previously asked questions per `(user, country)` are stored in SQLite (`data/quiz.db`) and excluded from future LLM prompts so you get new questions every time.
- **LLM Generation & Evaluation**: Supports **Google Gemini**, **OpenAI / OpenAI-compatible** (Groq, OpenRouter, Ollama), and **Anthropic Claude** for generating mixed Multiple Choice & Short Answer questions and grading answers with personalized feedback and fun facts.
- **Points, Ranks & Passport Stamps**: Earn points with difficulty multipliers, streak bonuses, perfect quiz bonuses, and first-time country Passport Stamps, plus a global leaderboard.

## Quick Start
1. Install dependencies (already installed if cloned from this folder):
   ```bash
   npm install
   ```
2. Add your LLM API key to `.env` (or configure it live in the web UI via **LLM API Setup**):
   ```env
   LLM_PROVIDER=gemini
   GEMINI_API_KEY=your_api_key_here
   ```
3. Start the server:
   ```bash
   npm start
   ```
4. Open [http://localhost:3000](http://localhost:3000) in your browser.
