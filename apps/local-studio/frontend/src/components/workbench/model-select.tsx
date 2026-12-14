import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import "./model-select.css";
import { Check, ChevronDown, Cpu, Gauge, RefreshCw } from "lucide-react";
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
import { useWorkStore } from "@/lib/work/store";
import { cn } from "@/lib/utils";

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

export function ModelSelect({ compact = false, workStyle = false, gauge = false }: { compact?: boolean; workStyle?: boolean; gauge?: boolean }) {
  const selection = useWorkStore((s) => s.modelSelection);
  const selectionMode = useWorkStore((s) => s.modelSelectionMode);
  const setModelSelection = useWorkStore((s) => s.setModelSelection);
  const setModelSelectionMode = useWorkStore((s) => s.setModelSelectionMode);
  const [inventory, setInventory] = useState<StudioInventoryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showOther, setShowOther] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body = await loadEffectiveModelInventory();
      setInventory(body);
      const models = body.availableModels || [];
      const chatModels = models.filter((model) => model.chat_eligible === true);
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
          // Keep the user's reasoning-effort choice when inventory refreshes.
          if (next) setModelSelection({ ...state.modelSelection, provider: next.provider, model_id: next.model_id });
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
  const groups = useMemo(() => groupModels(eligibleModels), [eligibleModels]);
  const defaultModel = useMemo(() => preferredChatModel(eligibleModels), [eligibleModels]);
  const providerLabels = useMemo(
    () => new Map((inventory?.providers || []).map((provider) => [provider.id, provider.label])),
    [inventory],
  );
  const current = eligibleModels.find(
    (model) => model.provider === selection?.provider && model.model_id === selection?.model_id,
  );
  const [gaugeAdvanced,setGaugeAdvanced]=useState(false);
  const efforts=useMemo(()=>["auto",...new Set((current?.reasoning_efforts || []).filter(v=>v!=="auto"))],[current]);
  const tiers=useMemo(()=>["default",...new Set((current?.service_tiers || []).filter(v=>v!=="default"))],[current]);
  const effort=efforts.includes(selection.reasoning_effort || "auto") ? (selection.reasoning_effort || "auto") : "auto";
  const tier=tiers.includes(selection.service_tier || "default") ? (selection.service_tier || "default") : "default";
  const changeControls=(patch:Partial<StudioModelSelection>)=>{setModelSelection({...selection,...patch});};
  // The selected inventory record is the model sent to the provider in both
  // automatic-default and manual-selection modes. Never substitute a display fixture.
  const triggerLabel = current
    ? compact ? shortLabel(current) : (current.label || current.model_id)
    : loading ? "Checking…" : "Select model";
  const effortDisplayLabel = effort === "auto"
    ? "Default"
    : effort.charAt(0).toUpperCase() + effort.slice(1);
  const gaugeModelLabel = current?.label || current?.model_id || triggerLabel;

  return (
    <DropdownMenu>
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
          aria-label={`Model ${triggerLabel}; ${selectionMode === "auto" ? "automatically selected from inventory" : "manually selected"}; thinking effort ${effortDisplayLabel}. Open model and effort settings.`}
          title={`Model: ${triggerLabel} (${selectionMode === "auto" ? "automatic inventory selection" : "manual selection"}). Thinking effort: ${effortDisplayLabel}. Click to choose.`}
        >
          {gauge && workStyle ? <><Gauge className="as-model-pill__icon size-4" aria-hidden="true" /><span className="as-model-pill__text max-w-[13rem] truncate">{triggerLabel}</span>{effort !== "auto" && <span className="as-model-pill__effort">{effortDisplayLabel}</span>}<ChevronDown className="as-model-pill__chevron as-model-pill__text size-3 opacity-60" aria-hidden="true" /></> : gauge ? <Gauge className="size-5" aria-hidden="true" /> : compact ? <Cpu className="size-4" aria-hidden="true" /> : <><Cpu className="size-3.5 shrink-0 opacity-75" aria-hidden="true"/><span className="max-w-40 truncate">{triggerLabel}</span><ChevronDown className="size-3 opacity-70" /></>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={workStyle ? 'end' : 'start'} sideOffset={8} collisionPadding={12} className={cn("flex max-h-[min(72dvh,420px)] w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5", workStyle && "w-72 rounded-xl border-border/70 bg-popover/95 shadow-xl backdrop-blur-xl")}>
        {gauge && <div className="code-gauge-controls" onKeyDown={e=>e.stopPropagation()}>
          <div className="code-gauge-model" title={gaugeModelLabel}>{gaugeModelLabel}</div>
          {(efforts.length > 1 || tiers.length > 1) && <button type="button" className="code-gauge-heading" aria-expanded={gaugeAdvanced} onClick={()=>setGaugeAdvanced(v=>!v)}><span>Model settings</span><ChevronDown size={14}/></button>}
          {!gaugeAdvanced && efforts.length > 1 && <label className="code-gauge-effort"><span>Thinking effort <strong>{effortDisplayLabel}</strong></span><input aria-label="Thinking effort" className="as-effort-slider" style={{ "--fill": (efforts.indexOf(effort) / (efforts.length - 1)) * 100 + "%" } as CSSProperties} type="range" min={0} max={efforts.length-1} value={efforts.indexOf(effort)} onChange={e=>changeControls({reasoning_effort:efforts[Number(e.target.value)]})}/></label>}
          {gaugeAdvanced && <div className="code-gauge-advanced">
            {efforts.length > 1 && <label>Thinking effort<select value={effort} onChange={e=>changeControls({reasoning_effort:e.target.value})}>{efforts.map(v=><option key={v} value={v}>{v==="auto"?"Default":v}</option>)}</select></label>}
            {tiers.length > 1 && <label>Speed<select value={tier} onChange={e=>changeControls({service_tier:e.target.value})}>{tiers.map(v=><option key={v} value={v}>{v==="default"?"Standard":v}</option>)}</select></label>}
          </div>}
        </div>}
        <div className="flex items-center justify-between px-2 py-1">
          <DropdownMenuLabel className="p-0">Model</DropdownMenuLabel>
          <button
            type="button"
            aria-label="Refresh model inventory"
            title="Refresh models"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            disabled={loading}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void refresh();
            }}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </button>
        </div>

        {loading && !inventory ? (
          <div className="px-2 py-4 text-xs text-muted-foreground">Checking providers…</div>
        ) : null}
        {error ? (
          <div className="px-2 py-2 text-[11px] leading-4 text-destructive">{error}</div>
        ) : null}
        {!loading && !error && !eligibleModels.length ? (
          <div className="px-2 py-3">
            <div className="text-xs font-medium text-foreground">Model inventory returned no chat options</div>
            <div className="mt-1 text-[11px] leading-4 text-muted-foreground">
              {(inventory?.providers || []).some((provider) => provider.configured)
                ? "Your session has configured providers, but discovery returned no chat-capable models. This is an inventory/runtime problem, not a request to add credentials."
                : "No model source was reported for this session. Check your Studio sign-in and the host's Workers AI binding."}
            </div>
            <div className="mt-2 text-[10px] text-muted-foreground">
              {(inventory?.providers || []).filter((provider) => provider.configured).length} configured providers
              {" · "}{(inventory?.availableModels || []).length} discovered models
            </div>
            <button
              type="button"
              className="mt-2 rounded-md border border-border px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:bg-muted"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void refresh();
              }}
            >
              Retry inventory
            </button>
          </div>
        ) : null}

        <div className="max-h-[288px] min-h-0 overflow-y-auto overscroll-contain pr-1">
        {eligibleModels.length ? (
          <>
            <DropdownMenuItem
              onSelect={() => {
                const next = defaultModel;
                setModelSelectionMode("auto");
                setModelSelection(next ? { provider: next.provider, model_id: next.model_id } : DEFAULT_SELECTION);
              }}
              className="min-h-9 gap-2 py-1.5"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[12px] font-medium">Auto</span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {defaultModel ? `Current inventory default: ${defaultModel.label || defaultModel.model_id}` : "No chat-capable model is available"}
                </span>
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
            {models.map((item) => {
              const next: StudioModelSelection = { provider: item.provider, model_id: item.model_id };
              const selected = selectionMode === "manual" && selection?.provider === item.provider && selection?.model_id === item.model_id;
              return (
                <DropdownMenuItem
                  key={`${item.provider}:${item.model_id}`}
                  onSelect={() => {
                    setModelSelectionMode("manual");
                    setModelSelection(next);
                    void persistEffectiveModelSelection(next);
                  }}
                  className={cn("min-h-9 gap-2 py-1.5", selected && "bg-muted")}
                >
                  <span className="flex min-w-0 flex-1 flex-col" title={item.model_id}>
                    <span className="break-words text-[12px]">{item.label || item.model_id}</span>
                    {(item.label && item.label !== item.model_id || !workStyle && item.context_window) ? <span className="truncate text-[10px] text-muted-foreground">
                      {item.model_id}
                      {!workStyle && item.context_window ? ` · ctx ${Math.round(Number(item.context_window) / 1000)}k` : ""}
                    </span> : null}
                  </span>
                  {selected ? <Check className="size-3.5 shrink-0" /> : null}
                </DropdownMenuItem>
              );
            })}
          </div>
        ))}

        {otherModels.length ? (
          <>
            <DropdownMenuSeparator />
            <button
              type="button"
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setShowOther((value) => !value);
              }}
            >
              <span>Other model types ({otherModels.length})</span>
              <ChevronDown className={cn("size-3 transition-transform", showOther && "rotate-180")} />
            </button>
            {showOther ? otherModels.map((item) => (
              <div key={`${item.provider}:${item.model_id}`} className="px-2 py-1.5 text-xs opacity-75">
                <div className="truncate text-foreground">{item.label || `${item.provider}:${item.model_id}`}</div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {eligibilityLabel(item.eligibility_reason)}
                </div>
              </div>
            )) : null}
          </>
        ) : null}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
