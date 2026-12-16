import type { ComponentProps } from "react";
import type { ThinkingOrb as CanvasOrb } from "thinking-orbs";

// jsdom does not implement canvas. Keep the status and accessible label in the real component.
export function ThinkingOrb(props: ComponentProps<typeof CanvasOrb>) {
  return <canvas aria-hidden={props["aria-hidden"]} data-testid="thinking-orb"
    data-state={props.state} data-size={props.size} data-speed={props.speed} />;
}
