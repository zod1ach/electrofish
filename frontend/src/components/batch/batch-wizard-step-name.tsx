/**
 * Wizard Step 1: Batch name + @tag input.
 * Auto-suggests tag from name, validates uniqueness in real-time.
 */

import { useEffect, useRef } from "react";
import { ArrowRight } from "lucide-react";
import type { WizardState, WizardAction } from "./batch-wizard-reducer";
import { checkTagUnique } from "@/lib/batch-files";
import { FieldGrid, FormField } from "@/components/ui/form-shell";
import { WizardFooter } from "./wizard-nav";

interface Props {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
  projectId: string;
  parentFileName: string;
  parentTag: string;
}

export function BatchWizardStepName({
  state,
  dispatch,
  projectId,
  parentFileName,
  parentTag,
}: Props) {
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Debounced tag uniqueness check
  useEffect(() => {
    if (!state.tag) return;

    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      const isUnique = await checkTagUnique(projectId, state.tag);
      if (!isUnique) {
        dispatch({ type: "SET_TAG_ERROR", error: `Tag @${state.tag} already exists` });
      }
    }, 300);

    return () => clearTimeout(debounceRef.current);
  }, [state.tag, projectId, dispatch]);

  const canAdvance = state.name.trim().length > 0 && state.tag.length > 0 && !state.tagError;

  return (
    <>
      <section className="ui-card p-4">
        <h3 className="ui-heading">Name the batch</h3>
        <p className="ui-help mt-0.5 max-w-[64ch]">
          Every run in the batch starts as a copy of{" "}
          <span className="text-ink-2">{parentFileName}</span>
          {parentTag && <span className="ui-num text-ink-2"> @{parentTag}</span>}; the parameters you sweep
          in step 3 are the only values that change.
        </p>

        <div className="mt-4">
          <FieldGrid>
            <div className="min-w-0" data-tip="The name shown for the batch folder in the file tree. Its runs are numbered under it.">
              <FormField
                id="batch-name"
                label="Batch name"
                value={state.name}
                onChange={(name) => dispatch({ type: "SET_NAME", name })}
                placeholder="For example, Current sweep"
                mono={false}
                inputMode="text"
                autoFocus
              />
            </div>
            <div
              className="min-w-0"
              data-tip="A short unique handle for the batch. Use lower-case letters, digits and underscores, up to 50 characters."
            >
              <FormField
                id="batch-tag"
                label="Tag"
                description="Identifies the batch and its runs. Filled in from the name"
                value={state.tag}
                onChange={(tag) => dispatch({ type: "SET_TAG", tag })}
                placeholder="auto_generated_from_name"
                prefix="@"
                inputMode="text"
                error={state.tagError || null}
                hint="Filled in from the name. Edit it if you like"
              />
            </div>
          </FieldGrid>
        </div>
      </section>

      <WizardFooter>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={!canAdvance}
          onClick={() => dispatch({ type: "NEXT_STEP" })}
          data-tip="Goes on to choose the batch type. Needs a name and a tag that is not already in use."
        >
          Next
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </WizardFooter>
    </>
  );
}
