import { Check, ChevronDown } from "lucide-react";
import type { ServiceTier } from "@/types";
import { PopoverMenuItem } from "../../design-system/components/popover/PopoverPrimitives";
import { ComposerActionMenu } from "./ComposerActionMenu";

type ComposerSpeedMenuProps = {
  disabled: boolean;
  selectedServiceTier: ServiceTier | null;
  onSelectServiceTier: (tier: "fast" | null) => void;
};

const speedOptions = [
  { label: "Standard", tier: null },
  { label: "Fast", tier: "fast" },
] as const;

export function ComposerSpeedMenu({
  disabled,
  selectedServiceTier,
  onSelectServiceTier,
}: ComposerSpeedMenuProps) {
  const speedLabel = speedOptions.find(({ tier }) => tier === selectedServiceTier)?.label ?? "Flex";

  return (
    <ComposerActionMenu
      label="Speed"
      className="composer-speed-menu"
      disabled={disabled}
      trigger={<><span>{speedLabel}</span><ChevronDown size={12} /></>}
    >
      {(close) => speedOptions.map(({ label, tier }) => {
        const active = tier === selectedServiceTier;
        return (
          <PopoverMenuItem
            key={label}
            role="menuitemradio"
            aria-checked={active}
            active={active}
            icon={<Check size={14} visibility={active ? "visible" : "hidden"} />}
            onClick={() => {
              onSelectServiceTier(tier);
              close();
            }}
          >
            {label}
          </PopoverMenuItem>
        );
      })}
    </ComposerActionMenu>
  );
}
