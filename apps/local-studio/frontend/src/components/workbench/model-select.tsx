import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import "./model-select.css";
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronRight, Cpu, Gauge, RefreshCw, RotateCcw, Search, Zap } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  MODEL_INVENTORY_CHANGED_EVENT,
  loadEffectiveModelInventory,
  persistEffectiveModelSelection,
  type StudioInventoryPayload,
} from "@/lib/work/model-inventory";
import { DEFAULT_SELECTION, preferredChatModel, shortLabel, type StudioInventoryModel, type StudioModelSelection } from "@/lib/work/models";
import {
  activeModelControlWarning,
  activeReasoningEffort,
  activeServiceTier,
  additionalServiceTiers,
  fastModeTitle,
  modelServiceTiers,
  reasoningEffortLabel,
  reasoningEffortOptions,
  serviceTierControlOptions,
  supportsFastMode,
} from "@/lib/work/model-controls";
import { useWorkStore } from "@/lib/work/store";
import { cn } from "@/lib/utils";

type PickerView = "controls" | "models";
type PendingModelControl = {
  kind: "reasoning_effort" | "service_tier";
  value: string;
  label: string;
  title?: string;
  description?: string;
};

function groupModels(models: StudioInventoryModel[]) {
  const groups = new Map<string, StudioInventoryModel[]>();
  for (const model of models) {
    const key = model.provider || "unknown";
    const list = groups.get(key) || [];
    list.push(model);
    groups.set(key, list);
  }
  return [...groups.entries()];
}

function eligibilityLabel(reason?: string | null) {
  if (reason === "provider_adapter_unavailable") return "No chat adapter yet";
  if (reason === "embedding_model") return "Embedding model";
  if (reason === "specialized_output_model") return "Specialized output model";
  if (reason === "capability_excludes_chat") return "Not a chat model";
  return "Chat capability not reported";
}

function tierLabel(value: string) {
  if (value === "default") return "Standard";
  if (value === "fast") return "Fast";
  if (value === "flex") return "Flex";
  return value.replace(/[_-]+/g, " ").replace(/^\\w/, letter => letter.toUpperCase());
}

export function ModelSelect({ compact = false, workStyle = false, gauge = false }: { compact?: boolean; workStyle?: boolean; gauge?: boolean }) {
  const selection = useWorkStore((s) => s.modelSelection);
  const selectionMode = useWorkStore((s) => s.modelSelectionMode);
  const setModelSelection = useWorkStore((s) => s.setModelSelection);
  const setModelSelectionMode = useWorkStore((s) => s.setModelSelectionMode);
  const [inventory, setInventory] = useState<StudioInventoryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showOther, setShowOther] = useState(false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PickerView>(gauge ? "controls" : "models");
  const [pendingControl, setPendingControl] = useState<PendingModelControl | null>(null);
  const [modelQuery, setModelQuery] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body = await loadEffectiveModelInventory();
      setInventory(body);
      const chatModels = (body.availableModels || []).filter((model) => model.chat_eligible === true);
      const state = useWorkStore.getState();
      const active = state.modelSelection;
      const activeIsEligible = chatModels.some(
        (model) => model.provider === active?.provider && model.model_id === active?.model_id,
      );
      // A transiently empty discovery result must not erase a previously
      // selected, credential-scoped model. The server still authorizes sends.
      if (chatModels.length) {
        if (state.modelSelectionMode === "auto") {
          const next = preferredChatModel(chatModels);
          if (next && (next.provider !== active?.provider || next.model_id !== active?.model_id)) {
            // Model controls belong to a specific model. Never carry an effort
            // or processing tier into a different automatic inventory choice.
            setModelSelection({ provider: next.provider, model_id: next.model_id });
          }
        } else if (!activeIsEligible) {
          const next = preferredChatModel(chatModels);
          if (next) {
            setModelSelectionMode("auto");
            setModelSelection({ provider: next.provider, model_id: next.model_id });
          }
        }
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      setError(
        message.includes("401") || message.includes("unauthorized") || message.includes("studio_session_required")
          ? "The Studio session is not authorized to read model inventory. Refresh your sign-in; saved credentials have not been changed."
          : "Model discovery failed. Retry inventory or inspect the account/runtime connection; saved credentials have not been changed.",
      );
    } finally {
      setLoading(false);
    }
  }, [setModelSelection, setModelSelectionMode]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await refresh();
    };
    void run();
    const onChanged = () => void run();
    window.addEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    return () => {
      active = false;
      window.removeEventListener(MODEL_INVENTORY_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
    };
  }, [refresh]);

  const eligibleModels = useMemo(
    () => (inventory?.availableModels || []).filter((model) => model.chat_eligible === true),
    [inventory],
  );
  const otherModels = useMemo(
    () => (inventory?.availableModels || []).filter((model) => model.chat_eligible !== true),
    [inventory],
  );
  const providerLabels = useMemo(
    () => new Map((inventory?.providers || []).map((provider) => [provider.id, provider.label])),
    [inventory],
  );
  const filteredModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return eligibleModels;
    return eligibleModels.filter(model => [
      model.label, model.model_id, model.provider, providerLabels.get(model.provider),
    ].some(value => String(value || "").toLowerCase().includes(query)));
  }, [eligibleModels, modelQuery, providerLabels]);
  const filteredOtherModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return otherModels;
    return otherModels.filter(model => [
      model.label, model.model_id, model.provider, providerLabels.get(model.provider),
    ].some(value => String(value || "").toLowerCase().includes(query)));
  }, [otherModels, modelQuery, providerLabels]);
  const groups = useMemo(() => groupModels(filteredModels), [filteredModels]);
  const defaultModel = useMemo(() => preferredChatModel(eligibleModels), [eligibleModels]);
  const current = eligibleModels.find(
    (model) => model.provider === selection?.provider && model.model_id === selection?.model_id,
  );
  const effortOptions = useMemo(() => reasoningEffortOptions(current), [current]);
  const effort = activeReasoningEffort(current, selection);
  const effortDisplayLabel = effortOptions.length && effort !== "auto" ? reasoningEffortLabel(current, effort) : null;
  const effortControlLabel = effort === "auto" ? "Automatic" : effortDisplayLabel;
  const tier = activeServiceTier(current, selection);
  const fastAvailable = supportsFastMode(current);
  const fastEnabled = fastAvailable && tier === "fast";
  const otherTiers = useMemo(() => additionalServiceTiers(current), [current]);
  const tierOptions = useMemo(() => serviceTierControlOptions(current), [current]);
  const controlWarning = activeModelControlWarning(current, effort, tier);
  const effortIndex = Math.max(0, effortOptions.findIndex(option => option.value === effort));
  const effortProgress = effortOptions.length > 1 ? (effortIndex / (effortOptions.length - 1)) * 100 : 0;
  const serviceTiers = modelServiceTiers(current);

  const applyEffort = (value: string) => {
    if (!current) return;
    const next: StudioModelSelection = { provider: current.provider, model_id: current.model_id };
    if (value !== "auto") next.reasoning_effort = value;
    if (selection.service_tier && serviceTiers.includes(selection.service_tier) && selection.service_tier !== "default") {
      next.service_tier = selection.service_tier;
    }
    setModelSelection(next);
    setPendingControl(null);
  };

  const setEffort = (value: string) => {
    const option = effortOptions.find(item => item.value === value);
    if (option?.requires_confirmation) {
      setPendingControl({
        kind: "reasoning_effort",
        value,
        label: option.label || value,
        title: option.confirmation_title,
        description: option.confirmation_description || option.warning,
      });
      return;
    }
    applyEffort(value);
  };

  const applyTier = (value: string) => {
    if (!current) return;
    const next: StudioModelSelection = { provider: current.provider, model_id: current.model_id };
    if (selection.reasoning_effort && effortOptions.some(option => option.value === selection.reasoning_effort)) {
      next.reasoning_effort = selection.reasoning_effort;
    }
    if (value !== "default") next.service_tier = value;
    setModelSelection(next);
    setPendingControl(null);
  };

  const setTier = (value: string) => {
    const option = tierOptions.find(item => item.value === value);
    if (option?.requires_confirmation) {
      setPendingControl({
        kind: "service_tier",
        value,
        label: option.label || tierLabel(value),
        title: option.confirmation_title,
        description: option.confirmation_description || option.warning,
      });
      return;
    }
    applyTier(value);
  };

  const confirmPendingControl = () => {
    if (!pendingControl) return;
    if (pendingControl.kind === "reasoning_effort") applyEffort(pendingControl.value);
    else applyTier(pendingControl.value);
  };

  const resetControls = () => {
    if (!current) return;
    setModelSelection({ provider: current.provider, model_id: current.model_id });
    setPendingControl(null);
  };

  // The selected inventory record is the exact provider/model used for dispatch.
  const triggerLabel = current
    ? shortLabel(current)
    : loading ? "Checking…" : "Select model";
  const effortSuffix = effortDisplayLabel ? ` · ${effortDisplayLabel}` : "";
  const gaugeModelLabel = current?.label || current?.model_id || triggerLabel;
  const fastTitle = fastModeTitle(current);
  const hasOverrides = Boolean(selection.reasoning_effort && selection.reasoning_effort !== "auto")
    || Boolean(selection.service_tier && selection.service_tier !== "default");

  const selectModel = (next: StudioModelSelection, mode: "auto" | "manual") => {
    setModelSelectionMode(mode);
    setModelSelection(next);
    setPendingControl(null);
    setModelQuery("");
    if (mode === "manual" && next.provider && next.model_id) void persistEffectiveModelSelection(next);
  };

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        setView(nextOpen && gauge ? "controls" : "models");
        if (!nextOpen) {
          setShowOther(false);
          setPendingControl(null);
          setModelQuery("");
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
            compact && "size-8 shrink-0 justify-center p-0",
            workStyle && !gauge && "max-w-[170px] rounded-lg bg-muted/50 text-foreground/90 hover:bg-muted/80",
            gauge && !workStyle && "size-10 justify-center p-0",
            gauge && workStyle && "as-model-pill h-8 gap-1.5 px-3 text-[13px] text-foreground/85 hover:bg-muted/70",
          )}
          aria-label={`Model ${triggerLabel}${effortSuffix}; ${selectionMode === "auto" ? "default inventory routing" : "manually selected"}${fastEnabled ? "; fast processing enabled" : ""}. Open model controls.`}
          title={`Model: ${triggerLabel}${effortSuffix}. ${fastEnabled ? fastTitle : "Open model controls"}`}
        >
          {gauge && workStyle ? <>
            {fastEnabled ? <Zap className="size-3.5 shrink-0 text-sky-400" aria-hidden="true" /> : null}
            <span className="as-model-pill__text max-w-[13rem] truncate">{triggerLabel}</span>
            {effortDisplayLabel ? <span className="as-model-pill__effort">{effortDisplayLabel}</span> : null}
            <ChevronDown className="as-model-pill__chevron size-3 opacity-60" aria-hidden="true" />
          </> : gauge ? <Gauge className="size-5" aria-hidden="true" /> : compact ? <Cpu className="size-4" aria-hidden="true" /> : <>
            <Cpu className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
            <span className="max-w-40 truncate">{triggerLabel}</span>
            <ChevronDown className="size-3 opacity-70" aria-hidden="true" />
          </>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={workStyle ? "end" : "start"}
        sideOffset={8}
        collisionPadding={12}
        className={cn(
          "flex max-h-[min(72dvh,420px)] w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5",
          workStyle && "w-72 rounded-xl border-border/70 bg-popover/95 shadow-xl backdrop-blur-xl",
        )}
      >
        {gauge && view === "controls" ? (
          <div className="as-model-controls" onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}>
            <div className="as-model-controls__head">
              <div className="as-model-controls__side">
                {fastAvailable ? (
                  <button
                    type="button"
                    className={cn("as-model-fast-toggle", fastEnabled && "is-active")}
                    aria-label={fastEnabled ? "Disable fast processing" : "Enable fast processing"}
                    aria-pressed={fastEnabled}
                    title={fastTitle}
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      setTier(fastEnabled ? "default" : "fast");
                    }}
                  >
                    <Zap className="size-4" aria-hidden="true" />
                  </button>
                ) : <span className="as-model-controls__spacer" />}
              </div>
              <div className="as-model-controls__identity">
                {effortOptions.length ? <div className="as-model-controls__effort">{effortControlLabel}</div> : null}
                <button
                  type="button"
                  className="as-model-controls__model"
                  title="Choose a different model"
                  onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    setModelQuery("");
                    setView("models");
                  }}
                >
                  <span className="truncate">{gaugeModelLabel}</span>
                  <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>
              <div className="as-model-controls__side as-model-controls__side--end">
                <button
                  type="button"
                  className="as-model-reset"
                  aria-label="Reset model controls to provider defaults"
                  title="Reset to model defaults"
                  disabled={!hasOverrides}
                  onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    resetControls();
                  }}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            {effortOptions.length > 1 ? (
              <div className="as-model-effort">
                <div
                  className={cn("as-model-effort__rail", fastEnabled && "is-fast")}
                  style={{ "--fill": `${effortProgress}%` } as CSSProperties}
                >
                  <span className="as-model-effort__progress" />
                  {effortOptions.map((option, index) => (
                    <span
                      key={option.value}
                      className={cn("as-model-effort__tick", index <= effortIndex && "is-filled")}
                      style={{ left: `${(index / (effortOptions.length - 1)) * 100}%` }}
                    />
                  ))}
                  <input
                    type="range"
                    min={0}
                    max={effortOptions.length - 1}
                    step={1}
                    value={effortIndex}
                    aria-label="Reasoning effort"
                    aria-valuetext={effortControlLabel || effort}
                    title={effortOptions[effortIndex]?.description || effortControlLabel || "Reasoning effort"}
                    onChange={event => setEffort(effortOptions[Number(event.target.value)]?.value || "auto")}
                    className="as-model-effort__input"
                  />
                </div>
                <div className="as-model-effort__labels" aria-hidden="true">
                  <span>{effortOptions[0].value === "auto" ? "Auto" : effortOptions[0].label}</span>
                  <span>{effortOptions[effortOptions.length - 1].label}</span>
                </div>
              </div>
            ) : null}

            {pendingControl ? (
              <div className="as-model-control-confirm" role="alert">
                <div className="as-model-control-confirm__copy">
                  <strong>{pendingControl.title || `Apply ${pendingControl.label}?`}</strong>
                  <span>{pendingControl.description || "This provider control has additional effects. Confirm to apply it."}</span>
                </div>
                <div className="as-model-control-confirm__actions">
                  <button type="button" onClick={() => setPendingControl(null)}>Cancel</button>
                  <button type="button" onClick={confirmPendingControl}>Confirm</button>
                </div>
              </div>
            ) : null}

            {controlWarning ? (
              <div className="as-model-control-warning" role="status">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{controlWarning}</span>
              </div>
            ) : null}

            {otherTiers.length && !fastEnabled ? (
              <label className="as-model-processing">
                <span>Processing</span>
                <select aria-label="Processing tier" value={tier} onChange={event => setTier(event.target.value)}>
                  {["default", ...otherTiers].map(value => {
                    const option = tierOptions.find(item => item.value === value);
                    return <option key={value} value={value}>{option?.label || tierLabel(value)}</option>;
                  })}
                </select>
              </label>
            ) : null}

            {loading ? <div className="as-model-controls__foot">Refreshing provider capabilities…</div> : null}
            {error ? <div className="as-model-controls__error" role="status">{error}</div> : null}
          </div>
        ) : null}

        {(!gauge || view === "models") ? (
          <>
            <div className="flex items-center justify-between px-2 py-1">
              <div className="flex min-w-0 items-center gap-1.5">
                {gauge ? (
                  <button
                    type="button"
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label="Back to model controls"
                    title="Back"
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      setView("controls");
                    }}
                  >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                <DropdownMenuLabel className="truncate p-0">Select model</DropdownMenuLabel>
              </div>
              <button
                type="button"
                aria-label="Refresh model inventory"
                title="Refresh models"
                className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                disabled={loading}
                onClick={event => {
                  event.preventDefault();
                  event.stopPropagation();
                  void refresh();
                }}
              >
                <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              </button>
            </div>

            {loading && !inventory ? <div className="px-2 py-4 text-xs text-muted-foreground">Checking providers…</div> : null}
            {error ? <div className="px-2 py-2 text-[11px] leading-4 text-destructive">{error}</div> : null}
            {!loading && !error && !eligibleModels.length ? (
              <div className="px-2 py-3">
                <div className="text-xs font-medium text-foreground">No chat models discovered</div>
                <div className="mt-1 text-[11px] leading-4 text-muted-foreground">
                  {(inventory?.providers || []).some(provider => provider.configured)
                    ? "Configured providers returned no chat-capable models. This is an inventory/runtime issue, not a request to add credentials."
                    : "No model source was reported for this session. Check Studio sign-in and the host's Workers AI binding."}
                </div>
                <div className="mt-2 text-[10px] text-muted-foreground">
                  {(inventory?.providers || []).filter(provider => provider.configured).length} configured providers
                  {" · "}{(inventory?.availableModels || []).length} discovered models
                </div>
                <button
                  type="button"
                  className="mt-2 rounded-md border border-border px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:bg-muted"
                  onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    void refresh();
                  }}
                >
                  Retry inventory
                </button>
              </div>
            ) : null}

            <div className="relative px-2 pb-2">
              <Search className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                value={modelQuery}
                onChange={event => setModelQuery(event.target.value)}
                onKeyDown={event => event.stopPropagation()}
                aria-label="Find a model"
                placeholder="Find a model…"
                className="h-8 w-full rounded-md border border-border/80 bg-background/60 pl-8 pr-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-primary"
              />
            </div>

            <div className="max-h-[320px] min-h-0 overflow-y-auto overscroll-contain pr-1">
              {eligibleModels.length ? (
                <>
                  <DropdownMenuItem
                    onSelect={() => {
                      const next = defaultModel;
                      selectModel(next ? { provider: next.provider, model_id: next.model_id } : DEFAULT_SELECTION, "auto");
                    }}
                    className="min-h-10 gap-2 py-1.5"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-medium">Automatic</span>
                      <span className="block truncate text-[10px] text-muted-foreground">Recommended model routing</span>
                    </span>
                    {selectionMode === "auto" ? <Check className="size-3.5 shrink-0" /> : null}
                  </DropdownMenuItem>
                </>
              ) : null}

              {groups.map(([provider, models]) => (
                <div key={provider}>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    {providerLabels.get(provider) || provider}
                  </DropdownMenuLabel>
                  {models.map(item => {
                    const next: StudioModelSelection = { provider: item.provider, model_id: item.model_id };
                    const selected = selectionMode === "manual" && selection?.provider === item.provider && selection?.model_id === item.model_id;
                    return (
                      <DropdownMenuItem
                        key={`${item.provider}:${item.model_id}`}
                        onSelect={() => selectModel(next, "manual")}
                        className={cn("min-h-9 gap-2 py-1.5", selected && "bg-muted")}
                      >
                        <span className="flex min-w-0 flex-1 flex-col" title={item.model_id}>
                          <span className="break-words text-[12px]">{item.label || item.model_id}</span>
                          {(item.label && item.label !== item.model_id || !workStyle && item.context_window) ? (
                            <span className="truncate text-[10px] text-muted-foreground">
                              {item.model_id}
                              {!workStyle && item.context_window ? ` · ctx ${Math.round(Number(item.context_window) / 1000)}k` : ""}
                            </span>
                          ) : null}
                        </span>
                        {selected ? <Check className="size-3.5 shrink-0" /> : null}
                      </DropdownMenuItem>
                    );
                  })}
                </div>
              ))}

              {filteredOtherModels.length ? (
                <>
                  <DropdownMenuSeparator />
                  <button
                    type="button"
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    onClick={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      setShowOther(value => !value);
                    }}
                  >
                    <span>Other model types ({filteredOtherModels.length})</span>
                    <ChevronDown className={cn("size-3 transition-transform", showOther && "rotate-180")} />
                  </button>
                  {(showOther || Boolean(modelQuery.trim())) ? filteredOtherModels.map(item => (
                    <div key={`${item.provider}:${item.model_id}`} className="px-2 py-1.5 text-xs opacity-75">
                      <div className="truncate text-foreground">{item.label || `${item.provider}:${item.model_id}`}</div>
                      <div className="truncate text-[10px] text-muted-foreground">{eligibilityLabel(item.eligibility_reason)}</div>
                    </div>
                  )) : null}
                </>
              ) : null}
              {modelQuery.trim() && !filteredModels.length && !filteredOtherModels.length ? (
                <div className="px-2 py-4 text-center text-xs text-muted-foreground">No matching models</div>
              ) : null}
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
