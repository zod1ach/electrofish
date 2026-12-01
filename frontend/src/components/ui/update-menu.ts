import { useMemo } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import type { MenuItemDef } from "@/components/ui/menu";
import { useToast } from "@/components/ui/toast";
import { checkForUpdates, isDesktop, openWhatsNew } from "@/lib/updates";

const CHECK_TOAST = "update-check";

/**
 * The Help menu's update items: Check for updates and What's new. Empty in
 * a browser, where there is nothing to update.
 *
 * A check answers in a message ("You have the latest version, 2.7.0") or, when
 * there is a newer version, by opening the update card.
 */
export function useUpdateMenuItems(): MenuItemDef[] {
  const toast = useToast();
  return useMemo(() => {
    if (!isDesktop()) return [];
    const check = async () => {
      toast.show({ id: CHECK_TOAST, message: "Checking for updates…", duration: 0 });
      try {
        const state = await checkForUpdates();
        if (!state) {
          toast.dismiss(CHECK_TOAST);
        } else if (state.status === "not-available") {
          toast.show({ id: CHECK_TOAST, tone: "success", message: `You have the latest version, ${state.currentVersion}` });
        } else if (state.status === "error") {
          toast.show({
            id: CHECK_TOAST,
            tone: "error",
            message: "Could not check for updates",
            detail: state.message,
          });
        } else {
          // Available, downloading or downloaded: the update card shows it.
          toast.dismiss(CHECK_TOAST);
        }
      } catch (err) {
        toast.show({
          id: CHECK_TOAST,
          tone: "error",
          message: "Could not check for updates",
          detail: err instanceof Error && err.message ? err.message : undefined,
        });
      }
    };
    return [
      {
        label: "Check for updates",
        icon: RefreshCw,
        onSelect: () => void check(),
        tip: "Look for a newer version of ElectroFISH. Nothing is downloaded until you choose to.",
      },
      {
        label: "What's new",
        icon: Sparkles,
        onSelect: () => void openWhatsNew(),
        tip: "The release notes of the version you are running",
      },
    ];
  }, [toast]);
}
