import { ChevronDown, RotateCcw, Zap } from "lucide-react";
import type { ServiceTier } from "@/types";
import { ComposerActionMenu } from "./ComposerActionMenu";

type ComposerEffortMenuProps = {
  disabled: boolean;
  options: string[];
  defaultEffort: string | null;
  selectedEffort: string | null;
  onSelectEffort: (effort: string | null) => void;
  selectedServiceTier: ServiceTier | null;
  onSelectServiceTier: (tier: "fast" | null) => void;
};

export function ComposerEffortMenu({
  disabled,
  options,
  defaultEffort,
  selectedEffort,
  onSelectEffort,
  selectedServiceTier,
  onSelectServiceTier,
}: ComposerEffortMenuProps) {
  const fast = selectedServiceTier === "fast";
  const speed = fast ? "Fast" : selectedServiceTier === "flex" ? "Flex" : "Standard";
  const hasEffort = options.length > 0;
  const effort = selectedEffort ?? defaultEffort;
  const level = effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "Default";
  const label = hasEffort ? level : speed;
  const steps = hasEffort && !defaultEffort ? [null, ...options] : options;
  const position = Math.max(0, steps.findIndex((step) => step === effort));
  const triggerLabel = hasEffort
    ? `Thinking mode, ${level}${selectedServiceTier ? `, ${speed}` : ""}`
    : `Speed, ${speed}`;

  return (
    <ComposerActionMenu
      label={triggerLabel}
      className="composer-effort-menu"
      popupRole="dialog"
      disabled={disabled}
      trigger={
        <>
          {fast && <Zap size={14} fill="currentColor" aria-hidden />}
          <span>{label}{hasEffort && selectedServiceTier === "flex" && " · Flex"}</span>
          <ChevronDown size={12} />
        </>
      }
    >
      {() => (
        <>
          <div className="composer-effort-header">
            <button
              type="button"
              aria-label="Fast mode"
              aria-pressed={fast}
              title={fast ? "Turn off Fast mode" : "Turn on Fast mode"}
              onClick={() => onSelectServiceTier(fast ? null : "fast")}
            >
              <Zap size={16} fill={fast ? "currentColor" : "none"} aria-hidden />
            </button>
            <span>{label}</span>
            <button
              type="button"
              aria-label="Reset reasoning and speed"
              title="Reset reasoning and speed"
              onClick={() => {
                if (hasEffort) onSelectEffort(defaultEffort);
                onSelectServiceTier(null);
              }}
            >
              <RotateCcw size={16} aria-hidden />
            </button>
          </div>
          {steps.length > 1 && (
            <div className="composer-effort-slider">
              <div className="composer-effort-track" aria-hidden>
                <div style={{ width: `${(position / (steps.length - 1)) * 100}%` }} />
                {steps.map((step) => <i key={step ?? "default-effort"} />)}
              </div>
              <input
                type="range"
                aria-label="Reasoning level"
                aria-valuetext={level}
                min={0}
                max={steps.length - 1}
                value={position}
                onChange={(event) => onSelectEffort(steps[event.currentTarget.valueAsNumber])}
              />
            </div>
          )}
        </>
      )}
    </ComposerActionMenu>
  );
}
