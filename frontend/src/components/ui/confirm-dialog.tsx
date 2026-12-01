import { useState } from "react";
import { ModalShell } from "@/components/ui/modal-shell";

interface BaseProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

interface DestructiveConfirmProps extends BaseProps {
  mode: "destructive";
  /** The name/label the user must type to confirm */
  name: string;
  /** e.g. "project", "file", "member" */
  itemType?: string;
  /** The delete offers Undo for a few seconds afterwards. */
  undoable?: boolean;
}

interface StandardConfirmProps extends BaseProps {
  mode: "standard";
  /** The message shown, e.g. "Delete this panel?" */
  message: string;
  /** Heading above the message. Defaults to "Are you sure?". */
  title?: string;
  /** Label of the confirming button. Defaults to "Confirm". */
  confirmLabel?: string;
  /** Label of the dismissing button. Defaults to "Cancel". */
  cancelLabel?: string;
  /** "danger" paints the confirm button in the alert colour (discard / delete). */
  tone?: "default" | "danger";
}

type ConfirmDialogProps = DestructiveConfirmProps | StandardConfirmProps;

/**
 * Some callers pass all-caps titles such as "DISCARD CHANGES?". Headings are
 * sentence case, so an all-caps title is rendered as "Discard changes?".
 */
function sentenceCase(text: string): string {
  if (text !== text.toUpperCase() || !/[A-Z]/.test(text)) return text;
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onClose, onConfirm, mode } = props;
  const [typedName, setTypedName] = useState("");
  const [confirming, setConfirming] = useState(false);

  const isDestructive = mode === "destructive";
  const expectedName = isDestructive ? props.name : "";
  const isValid = !isDestructive || typedName === expectedName;

  const handleClose = () => {
    if (confirming) return;
    setTypedName("");
    onClose();
  };

  const handleConfirm = async () => {
    if (!isValid || confirming) return;
    setConfirming(true);
    try {
      await onConfirm();
    } finally {
      setConfirming(false);
      setTypedName("");
    }
  };

  if (isDestructive) {
    const itemType = props.itemType ?? "item";
    return (
      <ModalShell
        open={open}
        onClose={handleClose}
        layer="top"
        size="md"
        hideClose
        title={`Delete ${itemType}?`}
        description={
          props.undoable
            ? "This deletes it and everything in it. Undo appears for a few seconds afterwards."
            : "This permanently deletes it and everything in it. It cannot be undone."
        }
        onSubmit={(e) => {
          e.preventDefault();
          void handleConfirm();
        }}
        footer={
          <>
            <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={handleClose}
            disabled={confirming}
            data-tip="Close this dialog and change nothing"
          >
              Cancel
            </button>
            <button
              type="submit"
              className="ui-btn ui-btn-danger"
              disabled={!isValid || confirming}
              data-tip="Delete it for good. The button turns on once the typed name matches."
            >
              {confirming ? "Deleting…" : `Delete ${itemType}`}
            </button>
          </>
        }
      >
        <div className="ui-field">
          <p id="confirm-delete-hint" className="text-body text-ink-2">
            Type <span className="ui-num text-ink break-all">{expectedName}</span> to confirm.
          </p>
          <input
            type="text"
            value={typedName}
            onChange={(e) => setTypedName(e.target.value)}
            placeholder={expectedName}
            aria-label={`Type ${expectedName} to confirm`}
            aria-describedby="confirm-delete-hint"
            className="ui-input mt-1"
            data-tip="Type the name exactly as shown above, to show you mean to delete this"
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </div>
      </ModalShell>
    );
  }

  const danger = props.tone === "danger";
  return (
    <ModalShell
      open={open}
      onClose={handleClose}
      layer="top"
      size="sm"
      hideClose
      title={sentenceCase(props.title ?? "Are you sure?")}
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={handleClose}
            disabled={confirming}
            data-tip="Close this dialog and change nothing"
          >
            {props.cancelLabel ?? "Cancel"}
          </button>
          <button
            type="button"
            className={danger ? "ui-btn ui-btn-danger" : "ui-btn ui-btn-primary"}
            onClick={() => void handleConfirm()}
            disabled={confirming}
            autoFocus
          >
            {props.confirmLabel ?? "Confirm"}
          </button>
        </>
      }
    >
      <p className="text-body text-ink-2 max-w-[60ch]">{props.message}</p>
    </ModalShell>
  );
}
