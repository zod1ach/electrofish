import { ExternalLink } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { ReleaseNotes } from "@/components/ui/release-notes";
import { closeWhatsNew, desktop, useUpdates } from "@/lib/updates";

/**
 * "What's new": this version's release notes. Opens by itself once, on the
 * first start after an update, and from Help at any time. Desktop app only.
 */
export function WhatsNewDialog() {
  const { whatsNew, whatsNewOpen } = useUpdates();
  if (!desktop()) return null;
  const version = whatsNew?.version || desktop()?.version || "";
  const loading = whatsNewOpen && !whatsNew;
  return (
    <ModalShell
      open={whatsNewOpen}
      onClose={closeWhatsNew}
      size="lg"
      title={version ? `What's new in version ${version}` : "What's new"}
      description="The changes in the version you are running."
      footer={
        <button type="button" className="ui-btn ui-btn-primary" onClick={closeWhatsNew} data-tip="Close the release notes">
          Close
        </button>
      }
    >
      {loading ? (
        <p className="ui-help" role="status">
          Loading the release notes…
        </p>
      ) : whatsNew?.notes ? (
        <ReleaseNotes html={whatsNew.notes} label={`Release notes for version ${version}`} className="max-h-[55vh]" />
      ) : (
        <div className="flex flex-col items-start gap-3">
          <p className="text-body text-ink-2">
            The release notes could not be loaded. The computer may be offline. Every release and its notes are
            listed on the downloads page.
          </p>
          {whatsNew?.releasesUrl && (
            <a
              href={whatsNew.releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ui-btn ui-btn-secondary ui-btn-sm"
              data-tip="Open the list of releases in your web browser"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Downloads page
            </a>
          )}
        </div>
      )}
    </ModalShell>
  );
}
