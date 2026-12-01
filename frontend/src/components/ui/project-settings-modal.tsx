import { useState, useEffect } from "react";
import { updateLocalProject, type LocalProject } from "@/lib/local-db";
import { Loader2 } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";

interface ProjectSettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** The project being edited. */
  localProject?: LocalProject;
  /** Called after save */
  onSaved: () => void;
}

export function ProjectSettingsModal({ open, onClose, localProject, onSaved }: ProjectSettingsModalProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Initialize form values
  useEffect(() => {
    if (!open || !localProject) return;
    setName(localProject.name);
    setDescription(localProject.description ?? "");
    setError("");
  }, [open, localProject]);

  const handleSave = async () => {
    if (!name.trim()) { setError("Project name is required"); return; }
    setSaving(true);
    setError("");

    try {
      if (localProject) {
        await updateLocalProject(localProject.id, { name: name.trim(), description: description.trim() || null });
      }
      onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error && err.message ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="md"
      title="Project settings"
      description="Rename or describe this project."
      onSubmit={(e) => {
        e.preventDefault();
        void handleSave();
      }}
      footer={
        <>
          <button type="button" className="ui-btn ui-btn-ghost" onClick={onClose} data-tip="Close without saving the changes">
            Cancel
          </button>
          <button
            type="submit"
            className="ui-btn ui-btn-primary"
            disabled={saving}
            data-tip="Save the new name and description"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {saving ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <label className="ui-field" htmlFor="project-settings-name">
          <span className="ui-label">Name</span>
          <input
            id="project-settings-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="ui-input"
            aria-invalid={error && !name.trim() ? true : undefined}
            autoFocus
          />
        </label>

        <label className="ui-field" htmlFor="project-settings-description">
          <span className="ui-label">Description</span>
          <textarea
            id="project-settings-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this project for?"
            rows={3}
            className="ui-input h-auto resize-none py-2"
          />
        </label>

        {error && (
          <p role="alert" className="text-meta text-alert">
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
