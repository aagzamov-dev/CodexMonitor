import { Check, ChevronDown } from "lucide-react";
import type { ServiceTier } from "../../../types";
import { PopoverMenuItem } from "../../design-system/components/popover/PopoverPrimitives";
import { ComposerActionMenu } from "./ComposerActionMenu";
import { ComposerSpeedMenu } from "./ComposerSpeedMenu";

type ComposerMetaBarProps = {
  disabled: boolean;
  models: { id: string; displayName: string; model: string }[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
  reasoningOptions: string[];
  selectedEffort: string | null;
  onSelectEffort: (effort: string) => void;
  selectedServiceTier: ServiceTier | null;
  onSelectServiceTier: (tier: "fast" | null) => void;
  reasoningSupported: boolean;
};

export function ComposerMetaBar({
  disabled,
  models,
  selectedModelId,
  onSelectModel,
  reasoningOptions,
  selectedEffort,
  onSelectEffort,
  selectedServiceTier,
  onSelectServiceTier,
  reasoningSupported,
}: ComposerMetaBarProps) {
  const model = models.find((entry) => entry.id === selectedModelId);
  const modelLabel = model?.displayName || model?.model || (models.length ? "Model" : "No models");
  const effortLabel = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

  return (
    <div className="composer-meta">
      <ComposerActionMenu
        label="Model"
        className="composer-model-menu"
        disabled={disabled || models.length === 0}
        trigger={<><span>{modelLabel}</span><ChevronDown size={12} /></>}
      >
        {(close) => models.map((entry) => (
          <PopoverMenuItem
            key={entry.id}
            role="menuitemradio"
            aria-checked={selectedModelId === entry.id}
            active={selectedModelId === entry.id}
            icon={<Check size={14} visibility={selectedModelId === entry.id ? "visible" : "hidden"} />}
            onClick={() => {
              onSelectModel(entry.id);
              close();
            }}
          >
            {entry.displayName || entry.model}
          </PopoverMenuItem>
        ))}
      </ComposerActionMenu>
      {reasoningSupported && reasoningOptions.length > 0 && (
        <ComposerActionMenu
          label="Thinking mode"
          className="composer-effort-menu"
          disabled={disabled}
          trigger={<>{selectedEffort ? effortLabel(selectedEffort) : "Default"}<ChevronDown size={12} /></>}
        >
          {(close) => reasoningOptions.map((effort) => (
            <PopoverMenuItem
              key={effort}
              role="menuitemradio"
              aria-checked={selectedEffort === effort}
              active={selectedEffort === effort}
              icon={<Check size={14} visibility={selectedEffort === effort ? "visible" : "hidden"} />}
              onClick={() => {
                onSelectEffort(effort);
                close();
              }}
            >
              {effortLabel(effort)}
            </PopoverMenuItem>
          ))}
        </ComposerActionMenu>
      )}
      <ComposerSpeedMenu
        disabled={disabled}
        selectedServiceTier={selectedServiceTier}
        onSelectServiceTier={onSelectServiceTier}
      />
    </div>
  );
}
