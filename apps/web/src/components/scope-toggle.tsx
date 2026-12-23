import { setViewScopeAction } from "@/app/(app)/trees/[treeId]/actions";
import { segmentClass, segmentGroupClass } from "@/components/ui";
import type { ViewScope } from "@/lib/branch";

/**
 * "My branch / Everyone" toggle. Persists the signed-in user's choice in
 * `user_tree_preferences.view_scope` while keeping explicit `?scope=` URL
 * overrides working on direct links. A convenience filter, never a permission.
 */
export function ScopeToggle({
  treeId,
  basePath,
  scope,
  params,
  anchorName,
}: {
  treeId: string;
  basePath: string;
  scope: ViewScope;
  params: Record<string, string | undefined>;
  anchorName: string | null;
}) {
  return (
    <form
      action={setViewScopeAction}
      role="group"
      aria-label="Whose records to show"
      className={segmentGroupClass}
    >
      <input type="hidden" name="treeId" value={treeId} />
      <input type="hidden" name="basePath" value={basePath} />
      {Object.entries(params).map(([key, value]) =>
        value && key !== "scope" ? (
          <input key={key} type="hidden" name={`p:${key}`} value={value} />
        ) : null,
      )}
      <button
        type="submit"
        name="scope"
        value="branch"
        aria-pressed={scope === "branch"}
        title={
          anchorName
            ? `Blood relatives and partners of ${anchorName}`
            : "Set a starting person to use branch view"
        }
        className={`${segmentClass(scope === "branch")} cursor-pointer`}
      >
        My branch
      </button>
      <button
        type="submit"
        name="scope"
        value="all"
        aria-pressed={scope === "all"}
        className={`${segmentClass(scope === "all")} cursor-pointer`}
      >
        Everyone
      </button>
    </form>
  );
}
