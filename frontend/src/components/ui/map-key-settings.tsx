/**
 * Map key settings dialog — lets the user paste their own free Maptiler API key.
 *
 * Demo builds ship without a key, so map components show a banner pointing
 * users here. The key is saved to localStorage and the page reloads so all
 * map style URLs pick it up.
 */
import { useEffect, useState } from "react";
import { getMaptilerKey, setMaptilerKey } from "@/lib/maptiler-key";
import { ModalShell } from "@/components/ui/modal-shell";

interface MapKeySettingsProps {
  open: boolean;
  onClose: () => void;
}

export function MapKeySettings({ open, onClose }: MapKeySettingsProps) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (open) {
      setValue(getMaptilerKey());
      setSaved(false);
    }
  }, [open]);

  const handleSave = () => {
    if (!value.trim() || saved) return;
    setMaptilerKey(value);
    setSaved(true);
    setTimeout(() => {
      onClose();
      window.location.reload();
    }, 400);
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="md"
      title="Map key"
      description="Maps use Maptiler. Paste your own free key. It is stored only on this computer."
      onSubmit={(e) => {
        e.preventDefault();
        handleSave();
      }}
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={onClose}
            data-tip="Close without changing the key"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="ui-btn ui-btn-primary"
            disabled={!value.trim() || saved}
            data-tip="Keep the key on this computer and reload the app so the maps use it"
          >
            {saved ? "Reloading…" : "Save and reload"}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="ui-field" htmlFor="maptiler-key">
          <span className="ui-label">Maptiler API key</span>
          <input
            id="maptiler-key"
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Paste the key here"
            data-tip="Paste the key from your Maptiler account. It lets the maps draw coastlines and terrain."
            className="ui-input font-mono"
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </label>
        <p className="ui-help">
          No key yet? Create one free (no payment needed) at{" "}
          <a
            href="https://www.maptiler.com/cloud/"
            target="_blank"
            rel="noreferrer"
            data-tip="Open the Maptiler website in your browser to make a free account and copy a key"
            className="text-ink-2 underline decoration-rule-strong underline-offset-2 hover:text-ink"
          >
            maptiler.com/cloud
          </a>
          .
        </p>
      </div>
    </ModalShell>
  );
}
