# Tablemate

A board game companion that sits on the table, listens, and stays out of the way.
It helps with setup, teaching the rules, play and scoring, and it only speaks up when that's worth more than the interruption.

## How it behaves

| Phase | What Tablemate does |
|---|---|
| **Setup** | Shows a setup checklist for your exact player count and ticks steps off as it hears them ("ok, cards are dealt"). The next step's detail is the only one shown. |
| **Rules** | Gives you a teach script in order: the goal, then turn flow, then exceptions. Go at your own pace with an optional *read aloud*. It answers questions while you teach. |
| **Play** | Tracks the round and whose turn it is, keeps a reference card, and writes a short game log. It notices rule mistakes, steps you skipped, and questions the table can't settle. |
| **Wrap-up** | Gives you a score pad with the game's real scoring categories, works out the totals and the winner, and can write a short recap of the night. |

You can **ask it directly** any time by saying *"Tablemate, can I trade before rolling?"* or by typing in the bar. Direct questions always get an answer, spoken aloud if voice is on.

### Staying non-intrusive

Most of the work is deciding *not* to talk. There are three layers:

1. **Cheap local cues** (`src/lib/gate.ts`, `shouldCheck`). Speech is transcribed continuously, and nothing goes to Claude until a cue shows up. Cues include rule uncertainty ("wait, can you…", "I don't remember", "is that legal"), a phase change ("let's start", "last round"), or an occasional routine check on plain chatter. Even then it waits for a ~1.3 s pause in the conversation and never checks more often than every 6 s.
2. **The listener** (`/api/listen`). Claude reads the new transcript along with the playbook, the rulebook and the table state. It updates the state, then decides whether to speak, with a strong default toward silence. It stays quiet if the table is already working it out or someone has given the right answer. It returns a kind (answer, correction, reminder, phase, teach, tip), an urgency and a confidence score.
3. **Etiquette policy** (`admit`). The app, not the model, decides how loud a suggestion gets:
   - **voice**: only for direct questions and high-urgency corrections, and only if voice is on.
   - **card**: a quiet card with a soft chime.
   - **badge**: tucked into "💡 quiet thoughts", one tap away.
   - **drop**: discarded.

   Several rules feed into that decision. A minimum confidence depends on the presence level (quiet, balanced or guide). There's a cooldown between unprompted interruptions, and a topic raised once isn't repeated for 10 minutes. Anything waiting for a pause that the table never gives within 30 s is demoted to a badge. Each **"Not now"** makes it more reserved, and a 👍 resets that.

Every rule here is a pure function with unit tests (`npm test`), so the etiquette can be tuned without touching prompts. The decision loop itself lives in `src/lib/engine.ts`. Both the React hook and the eval harness drive it, so evals measure exactly what runs at the table.

The playbook also gives the gate a few **watch words**: words this particular game's rules tend to slip on (Catan: "robber", "bank"). Hearing one triggers a closer look, at most every 15 s.

### Accuracy

- **Rulebook grounding.** Upload the PDF (sent once to the Claude Files API and referenced by id) or paste rules or house rules. Claude is told to trust the rulebook over its memory.
- **Honest confidence.** The playbook reports `rulesConfidence`. When Claude doesn't know a game well and has no rulebook, the app says so instead of making rules up.
- **Prompt caching.** The rulebook and playbook form a stable prefix that is cached across the many listener calls in a game. Only the table state and the transcript change from call to call.

## Architecture

```
Browser (Next.js client)                          Server (Next.js route handlers)
───────────────────────                           ───────────────────────────────
mic ─► Soniox ─► transcript ─► shouldCheck   ─────► POST /api/listen   (structured: state + intervention)
                       │                               │
             wake word │                               ▼
                       └──────────────────────────► POST /api/ask      (streamed spoken answer / recap)
admit() ◄── intervention                          POST /api/prepare  (structured playbook for the game)
  ├─ voice (speechSynthesis)                      POST /api/rulebook (PDF ─► Files API)
  ├─ card / badge                                         │
  └─ drop                                                 ▼
localStorage: session survives refresh            Claude API (@anthropic-ai/sdk)
```

- `src/lib/gate.ts`: when to check and how loud to be (pure, tested)
- `src/lib/prompts.ts`: persona, listener, answer and recap prompts
- `src/lib/ai.ts`: everything asked of a model (server-only); `src/lib/providers/`: the Gemini and Claude specifics
- `src/hooks/useTable.ts`: the client orchestrator (transcript, listener loop, delivery into pauses)
- `src/hooks/useTranscriber.ts`: picks the engine: Soniox (`useCloudSpeech.ts`, knows voices apart), else the browser's own recognition (`useSpeech.ts`)
- `src/lib/voices.ts`: matches voices to players ("eu sou o Rafa")
- `src/app/api/stt-token`: mints the single-use key the browser streams with; audio never passes through this server
- `src/components/`: start screen, phase panels, companion feed

Tablemate runs on Gemini or Claude (`src/lib/providers/`), depending on which key is set; Gemini wins if both are. With Gemini, `gemini-3.5-flash-lite` listens and `gemini-3.8-flash` answers and prepares games. With Claude, `claude-opus-5-5` does everything. Override with `TABLEMATE_LISTENER_MODEL` and `TABLEMATE_ANSWER_MODEL`. See PLAN.md for eval results on both.

## Running it

```bash
cd tablemate
cp .env.example .env.local   # add your ANTHROPIC_API_KEY
npm install
npm run dev                  # http://localhost:3000
npm test                     # etiquette + eval-scoring unit tests
npm run eval                 # free dry run of the eval suite (see evals/README.md)
npm run eval -- --yes        # live eval run against Claude
npm run gamenight            # synthesize a noisy pt-BR game night (ElevenLabs)
npm run bakeoff              # compare speech-to-text providers on it
```

Keys (set as environment variables, never in code): `SONIOX_API_KEY` (live transcription; without it the app falls back to the browser's), `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` (app and evals; `GOOGLEAI_API_KEY` works too; in Claude Code cloud sessions, where that name is reserved, use `TABLEMATE_ANTHROPIC_API_KEY` or `CUSTOM_ANTHROPIC_API_KEY`), `ELEVENLABS_API_KEY` (synthetic game night, and later Tablemate's voice), `ASSEMBLYAI_API_KEY` (bake-off only).

The roadmap and milestone status are in [PLAN.md](PLAN.md).

The mic needs `localhost` or HTTPS. Put a phone or tablet in the middle of the table.

**Cost.** A cheap model listens all evening; a stronger one is asked only when there might be something worth saying, and it has the final word. With Gemini, measured per call: about $0.001 per listener check and $0.006 per expert review. A long simulated evening came to about 155 checks an hour, so roughly $0.30 an hour in all, plus $0.12 for Soniox. Playbooks are kept on the device, so replaying a game doesn't pay for it again.

## Putting it online

Every API route requires the access code (`TABLEMATE_ACCESS_CODE`), and every Claude call passes the spending caps first (`src/app/api/guard.ts`). See `.env.example` for the settings. It fails closed: without a code, or on Vercel without a database, it refuses to run.

- Each call sets aside an estimate and then records its real cost, so simultaneous requests can't slip past a cap. A cap can still be overshot slightly when a call costs more than its estimate, mostly with very long rulebooks.
- The per-game limit trusts the game id the browser sends. It stops a runaway game, not a determined friend; the daily limit is the real ceiling.
- Transcription is limited by streams per day, not dollars. Keep autopay off at Soniox, and set a monthly limit with your AI provider, as the final backstop.
- `TEST_DATABASE_URL=postgres://… npm test` also runs the counter tests against a real database.

## Known limits / next steps

- **Speech recognition.** Tested with synthetic voices in Chromium, not yet with real people around a phone. After a reconnect, voices are numbered afresh and players have to introduce themselves again.
- **Hidden information.** It never reveals hidden information, but it also can't see the board. Taking a photo of the board for setup checks and scoring is a natural addition.
- **Single device.** Each phone holds its own session. Shared multi-device state would let each player have their own view.
- **Rulebook size.** Uploads go through the app server, so hosting body limits apply (about 4.5 MB on Vercel). Large rulebooks should upload directly to storage.
- **Shared code, not accounts.** Everyone uses the same access code, and the spending limits are shared too.
