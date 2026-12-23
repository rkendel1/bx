/**
 * Your own rules. The generator never overwrites this file. Add queries, mutations and collections here too: any file in
 * feltkit/ that exports them becomes part of the application.
 */
export const rules = {
  /** Called before a change is put up for approval. Return a reason to leave it out, or null to let it through. */
  refuse(operation: string, input: Record<string, unknown>): string | null {
    void operation; void input;
    return null;
  },
};
