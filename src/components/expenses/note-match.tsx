"use client";

import { StickyNote } from "lucide-react";
import { HIDDEN, usePrivacy } from "@/components/ui/amount";
import { noteSnippet } from "@/lib/amount-search";

type Props = {
  expense: { concept: string | null; notes?: string | null };
  query: string;
};

/** The piece of the note that made a movement show up in a search. */
export function NoteMatch({ expense, query }: Props) {
  const { discrete } = usePrivacy();
  const snippet = noteSnippet(expense, query);
  if (!snippet) return null;
  // Notes often hold amounts: "ocultar números" covers them here too.
  const shown = (text: string) => (discrete ? text.replace(/\d[\d.,]*/g, HIDDEN) : text);
  return (
    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
      <StickyNote role="img" aria-label="Coincide en las notas" className="mr-1 inline h-3 w-3 align-[-1px]" />
      {shown(snippet.before)}
      <mark className="rounded-sm bg-primary/20 text-foreground">{shown(snippet.match)}</mark>
      {shown(snippet.after)}
    </p>
  );
}
