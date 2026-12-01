import { useEffect, useRef, useState } from "react";
import { Check, Download } from "lucide-react";
import { cn } from "@/lib/utils";

interface DownloadButtonProps {
  onClick: () => void | Promise<void>;
  /** Icon size in px. */
  size?: number;
  /** @deprecated colour comes from the theme; kept for call-site compatibility. */
  color?: string;
  className?: string;
  /** Accessible name, e.g. "Export North Sea Cable Study". */
  label?: string;
  /** Hover help: what the download holds. */
  tip?: string;
}

/**
 * Icon button that runs a download and briefly shows a check when it worked.
 */
export function DownloadButton({ onClick, size = 16, className, label = "Export", tip }: DownloadButtonProps) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (done) return;
    try {
      await onClick();
      setDone(true);
      timer.current = setTimeout(() => setDone(false), 2000);
    } catch {
      // Download failed — don't show success
    }
  };

  const Icon = done ? Check : Download;
  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn("ui-icon-btn", done && "text-good hover:text-good", className)}
      aria-label={done ? `${label}: done` : label}
      title={done ? "Exported" : label}
      data-tip={tip}
    >
      <Icon style={{ width: size, height: size }} aria-hidden="true" />
    </button>
  );
}
