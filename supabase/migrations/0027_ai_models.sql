-- Gemini models used by "Preguntar", renewed daily by /api/cron/ai-models with
-- the free ones that do best in an exam (src/lib/ai/exam.ts). A single row.
CREATE TABLE IF NOT EXISTS ai_models (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  models JSONB NOT NULL DEFAULT '[]'::jsonb,
  exams JSONB NOT NULL DEFAULT '[]'::jsonb,
  runs INT NOT NULL DEFAULT 0,
  prices_checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- No policies: only the server (service role) reads and writes it.
ALTER TABLE ai_models ENABLE ROW LEVEL SECURITY;
