import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, Check, ChevronDown, ChevronRight, ChevronUp, ListChecks,
  Mic, Paperclip, Plus, ShieldCheck, SlidersHorizontal, Square, X,
} from "lucide-react";
import type { AccessMode, FollowUpMessageBehavior, ThreadTokenUsage } from "../../../types";
import type { CodexArgsOption } from "../../threads/utils/codexArgsProfiles";
import { PopoverMenuItem } from "../../design-system/components/popover/PopoverPrimitives";
import { ComposerActionMenu } from "./ComposerActionMenu";

export type ComposerOptions = {
  onAddContext?: () => void;
  collaborationModes: { id: string; label: string }[];
  selectedCollaborationModeId: string | null;
  onSelectCollaborationMode: (id: string | null) => void;
  accessMode: AccessMode;
  onSelectAccessMode: (mode: AccessMode) => void;
  codexArgsOptions: CodexArgsOption[];
  selectedCodexArgsOverride: string | null;
  onSelectCodexArgsOverride?: (value: string | null) => void;
  followUpBehavior: FollowUpMessageBehavior;
  followUpDescription?: string;
  onSelectFollowUpBehavior?: (behavior: FollowUpMessageBehavior) => void;
  contextUsage: ThreadTokenUsage | null;
  contextActions: { id: string; label: string; title?: string; disabled?: boolean; onSelect: () => void | Promise<void> }[];
};

type ComposerOptionsMenuProps = {
  disabled: boolean;
  onAttach?: () => void;
  onToggleExpand?: () => void;
  isExpanded: boolean;
  dictation?: { icon: ReactNode; label: string; disabled: boolean; onClick: () => void };
  options?: ComposerOptions;
};

type OptionChoice = { value: string; label: string; checked: boolean; onSelect: () => void; disabled?: boolean };
type PanelId = "mode" | "permissions" | "follow-up" | "profile";
type MenuPanel = {
  title: string;
  value?: string;
  icon: ReactNode;
  items: OptionChoice[];
  description?: string;
};

const accessModes: { value: AccessMode; label: string }[] = [
  { value: "read-only", label: "Read only" },
  { value: "current", label: "On-Request" },
  { value: "full-access", label: "Full access" },
];

const behaviorOptions: { value: FollowUpMessageBehavior; label: string }[] = [
  { value: "queue", label: "Queue" },
  { value: "steer", label: "Steer" },
];

function OptionsContent({
  onAttach,
  onToggleExpand,
  isExpanded,
  dictation,
  options,
  close,
}: ComposerOptionsMenuProps & { close: () => void }) {
  const [panelId, setPanelId] = useState<PanelId | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const backAnchorRef = useRef<HTMLSpanElement | null>(null);
  const returnFocusTo = useRef<PanelId | null>(null);

  useEffect(() => {
    if (panelId) {
      backRef.current?.focus();
    } else if (returnFocusTo.current) {
      backAnchorRef.current?.parentElement?.querySelector<HTMLButtonElement>(
        `[data-composer-panel="${returnFocusTo.current}"]`,
      )?.focus();
      returnFocusTo.current = null;
    }
  }, [panelId]);

  const finish = (action: () => void) => {
    close();
    action();
  };
  const planMode = options?.collaborationModes.find((mode) => mode.id === "plan");
  const planSelected = options?.selectedCollaborationModeId === "plan";
  const simplePlanToggle = planMode && options?.collaborationModes.every((mode) => mode.id === "plan" || mode.id === "default");
  const contextWindow = options?.contextUsage?.modelContextWindow ?? 0;
  const usedTokens = options?.contextUsage?.last.totalTokens || options?.contextUsage?.total.totalTokens || 0;
  const contextUsage = contextWindow > 0 && usedTokens > 0
    ? Math.round(Math.max(0, 100 - usedTokens / contextWindow * 100))
    : null;

  const panels: Partial<Record<PanelId, MenuPanel>> = options ? {
    mode: {
      title: "Collaboration mode",
      value: options.collaborationModes.find((mode) => mode.id === options.selectedCollaborationModeId)?.label,
      icon: <ListChecks size={14} />,
      items: options.collaborationModes.map((mode) => ({
        value: mode.id,
        label: mode.label || mode.id,
        checked: options.selectedCollaborationModeId === mode.id,
        onSelect: () => options.onSelectCollaborationMode(mode.id),
      })),
    },
    permissions: {
      title: "Permissions",
      value: accessModes.find((mode) => mode.value === options.accessMode)?.label,
      icon: <ShieldCheck size={14} />,
      items: accessModes.map((mode) => ({
        ...mode,
        checked: options.accessMode === mode.value,
        onSelect: () => options.onSelectAccessMode(mode.value),
      })),
    },
    "follow-up": {
      title: "Follow-up behavior",
      value: behaviorOptions.find((behavior) => behavior.value === options.followUpBehavior)?.label,
      icon: <SlidersHorizontal size={14} />,
      description: options.followUpDescription,
      items: behaviorOptions.map((behavior) => ({
        ...behavior,
        checked: options.followUpBehavior === behavior.value,
        disabled: !options.onSelectFollowUpBehavior,
        onSelect: () => options.onSelectFollowUpBehavior?.(behavior.value),
      })),
    },
    profile: {
      title: "Codex args profile",
      value: options.codexArgsOptions.find((option) => option.value === (options.selectedCodexArgsOverride ?? ""))?.label,
      icon: <SlidersHorizontal size={14} />,
      items: options.codexArgsOptions.map((option) => ({
        value: option.value,
        label: option.label,
        checked: (options.selectedCodexArgsOverride ?? "") === option.value,
        onSelect: () => options.onSelectCodexArgsOverride?.(option.value || null),
      })),
    },
  } : {};

  const panel = panelId ? panels[panelId] : undefined;
  if (panel) {
    return (
      <>
        <button
          type="button"
          ref={backRef}
          className="ds-popover-item composer-menu-back"
          role="menuitem"
          aria-label={`Back from ${panel.title}`}
          onClick={() => {
            returnFocusTo.current = panelId;
            setPanelId(null);
          }}
        >
          <ArrowLeft size={14} aria-hidden />
          {panel.title}
        </button>
        {panel.items.map((item) => (
          <PopoverMenuItem
            key={item.value}
            role="menuitemradio"
            aria-checked={item.checked}
            active={item.checked}
            disabled={item.disabled}
            icon={<Check size={14} visibility={item.checked ? "visible" : "hidden"} />}
            onClick={() => finish(item.onSelect)}
          >
            {item.label}
          </PopoverMenuItem>
        ))}
        {panel.description && <div className="composer-menu-detail">{panel.description}</div>}
      </>
    );
  }

  function subMenu(id: PanelId) {
    const panel = panels[id];
    if (!panel) return null;
    return (
      <PopoverMenuItem
        role="menuitem"
        icon={panel.icon}
        aria-haspopup="menu"
        data-composer-panel={id}
        onClick={() => setPanelId(id)}
      >
        <span className="composer-menu-option">
          {panel.title}
          <span className="composer-menu-option-value">{panel.value}<ChevronRight size={12} aria-hidden /></span>
        </span>
      </PopoverMenuItem>
    );
  }

  return (
    <>
      <span ref={backAnchorRef} hidden />
      <PopoverMenuItem
        role="menuitem"
        onClick={() => onAttach && finish(onAttach)}
        disabled={!onAttach}
        icon={<Paperclip size={14} />}
      >
        Attach images
      </PopoverMenuItem>
      {options?.onAddContext && (
        <PopoverMenuItem role="menuitem" icon={<Plus size={14} />} onClick={() => finish(() => options.onAddContext?.())}>
          <span className="composer-menu-option">
            Add context
            {contextUsage !== null && <span className="composer-menu-option-value">{contextUsage}% free</span>}
          </span>
        </PopoverMenuItem>
      )}
      {options && (simplePlanToggle ? (
        <PopoverMenuItem
          role="menuitemcheckbox"
          aria-checked={planSelected}
          icon={<ListChecks size={14} />}
          onClick={() => finish(() => options.onSelectCollaborationMode(
            planSelected
              ? options.collaborationModes.find((mode) => mode.id === "default")?.id ?? null
              : "plan",
          ))}
        >
          <span className="composer-menu-option">
            Plan mode
            <span className={`composer-plan-switch${planSelected ? " is-on" : ""}`} aria-hidden />
          </span>
        </PopoverMenuItem>
      ) : options.collaborationModes.length > 0 && subMenu("mode"))}
      {subMenu("permissions")}
      {dictation && (
        <PopoverMenuItem role="menuitem" icon={dictation.icon} disabled={dictation.disabled} onClick={() => finish(dictation.onClick)}>
          {dictation.label === "Start dictation" ? "Voice input" : dictation.label}
        </PopoverMenuItem>
      )}
      {subMenu("follow-up")}
      {options && options.codexArgsOptions.length > 1 && options.onSelectCodexArgsOverride && subMenu("profile")}
      {onToggleExpand && (
        <PopoverMenuItem
          role="menuitem"
          icon={isExpanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          onClick={() => finish(onToggleExpand)}
        >
          {isExpanded ? "Collapse input" : "Expand input"}
        </PopoverMenuItem>
      )}
      {options?.contextActions.map((action) => (
        <PopoverMenuItem
          key={action.id}
          role="menuitem"
          title={action.title}
          disabled={action.disabled}
          onClick={() => finish(() => void action.onSelect())}
        >
          {action.label}
        </PopoverMenuItem>
      ))}
    </>
  );
}

export function ComposerOptionsMenu(props: ComposerOptionsMenuProps) {
  return (
    <ComposerActionMenu
      label="Composer actions"
      className="composer-options-menu"
      disabled={props.disabled}
      trigger={<Plus size={16} aria-hidden />}
    >
      {(close) => <OptionsContent {...props} close={close} />}
    </ComposerActionMenu>
  );
}

export function dictationMenuIcon(processing: boolean, listening: boolean) {
  if (processing) return <X size={14} />;
  if (listening) return <Square size={14} />;
  return <Mic size={14} />;
}
