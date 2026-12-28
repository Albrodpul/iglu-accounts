import type { SupabaseClient } from "@supabase/supabase-js";

export type AiModelsRow = {
  models: unknown;
  exams: unknown;
  runs: number;
  prices_checked_at: string;
};

/** Single-row table without RLS policies: only works with the service client. */
export function createAiModelsRepo(client: SupabaseClient) {
  return {
    async find(): Promise<AiModelsRow | null> {
      const { data, error } = await client
        .from("ai_models")
        .select("models, exams, runs, prices_checked_at")
        .maybeSingle();
      if (error) throw error;
      return data;
    },

    async save(values: Partial<AiModelsRow>) {
      const { error } = await client
        .from("ai_models")
        .upsert({ id: true, ...values, updated_at: new Date().toISOString() });
      if (error) throw error;
    },
  };
}
