import { Navbar } from "@/components/layout/navbar";
import { PersistUserName } from "@/components/layout/persist-user-name";
import { PullToRefresh } from "@/components/layout/pull-to-refresh";
import { DiscreteModeProvider } from "@/contexts/discrete-mode";
import { ThemeProvider } from "@/contexts/theme";
import { getAccounts, getSelectedAccountId, setSelectedAccount, getUserDisplayName, getDiscreteMode } from "@/actions/accounts";
import { getCategories } from "@/actions/categories";
import { isAiConfigured } from "@/lib/ai/gemini";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [accounts, selectedAccountId, userName, discreteMode] = await Promise.all([
    getAccounts(),
    getSelectedAccountId(),
    getUserDisplayName(),
    getDiscreteMode(),
  ]);

  // Auto-select first account if none selected or selected one no longer exists
  let effectiveAccountId: string | null = selectedAccountId;
  if (accounts.length > 0 && (!effectiveAccountId || !accounts.find((a) => a.id === effectiveAccountId))) {
    effectiveAccountId = accounts[0].id;
    await setSelectedAccount(accounts[0].id);
  }

  const categories = await getCategories();
  const currentAccount = accounts.find((a) => a.id === effectiveAccountId);

  return (
    <ThemeProvider>
    <DiscreteModeProvider initialDiscrete={discreteMode}>
      <PersistUserName name={userName} />
      <PullToRefresh />
      <div className="min-h-screen bg-background">
        <Navbar
          accountName={currentAccount?.name}
          accounts={accounts.map((account) => ({ id: account.id, name: account.name }))}
          currentAccountId={effectiveAccountId}
          categories={categories}
          hasInvestments={currentAccount?.has_investments ?? false}
          aiEnabled={isAiConfigured()}
        />
        <main className="pt-14 pb-28 md:ml-56 md:pb-10">
          <div className="mx-auto w-full max-w-6xl px-4 pt-4 md:px-8 md:pt-8">
            <div className="page-enter">{children}</div>
          </div>
        </main>
      </div>
    </DiscreteModeProvider>
    </ThemeProvider>
  );
}
