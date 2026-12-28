import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createAccountsRepo } from "./accounts";
import { createCategoriesRepo } from "./categories";
import { createExpensesRepo } from "./expenses";
import { createRecurringRepo } from "./recurring";
import { createInvestmentsRepo } from "./investments";
import { createNotificationsRepo } from "./notifications";
import { createPasskeysRepo } from "./passkeys";
import { createUserPreferencesRepo } from "./user-preferences";
import { createAiModelsRepo } from "./ai-models";

export const getDb = cache(async () => {
  const client = await createClient();
  return {
    accounts: createAccountsRepo(client),
    categories: createCategoriesRepo(client),
    expenses: createExpensesRepo(client),
    recurring: createRecurringRepo(client),
    investments: createInvestmentsRepo(client),
    notifications: createNotificationsRepo(client),
    passkeys: createPasskeysRepo(client),
    userPreferences: createUserPreferencesRepo(client),
  };
});

export type Db = Awaited<ReturnType<typeof getDb>>;

export function getServiceDb() {
  const client = createServiceClient();
  return {
    accounts: createAccountsRepo(client),
    categories: createCategoriesRepo(client),
    expenses: createExpensesRepo(client),
    recurring: createRecurringRepo(client),
    investments: createInvestmentsRepo(client),
    notifications: createNotificationsRepo(client),
    passkeys: createPasskeysRepo(client),
    userPreferences: createUserPreferencesRepo(client),
    aiModels: createAiModelsRepo(client),
  };
}

export type ServiceDb = ReturnType<typeof getServiceDb>;
