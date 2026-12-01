import { useRef, useEffect } from "react";
import Avatar from "boring-avatars";
import { cn } from "@/lib/utils";

/* A quiet subsea palette: the marble is an identity mark, not decoration, so
   it uses the surface greys with one `info` accent instead of five brights. */
const COLORS = ["#0C1114", "#172026", "#2C3A43", "#2F6F86", "#4FC3F7"];

interface ProjectAvatarProps {
  projectId: string;
  className?: string;
}

/**
 * Renders a deterministic generative marble pattern for a project.
 * Strips the fixed width/height from boring-avatars SVG so it fills its container.
 */
export function ProjectAvatar({ projectId, className }: ProjectAvatarProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const svg = el.querySelector("svg");
    if (svg) {
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.setAttribute("preserveAspectRatio", "xMidYMid slice");
      svg.style.width = "100%";
      svg.style.height = "100%";
      svg.style.display = "block";
    }
  });

  return (
    <div ref={wrapperRef} className={cn("overflow-hidden rounded-md", className)} aria-hidden="true">
      <Avatar size={80} square name={projectId} variant="marble" colors={COLORS} />
    </div>
  );
}
