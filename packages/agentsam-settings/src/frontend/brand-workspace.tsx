import "./brand-workspace.css";
import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { brandColors, normalizeBrandWorkspace, renderBrandCoverSvg, type BrandWorkspaceEntry } from "@inneranimalmedia/agentsam-brand/workspace";

type View = "overview" | "assets" | "sources" | "usage" | "review";
type FormMode = "create" | "edit" | null;
type BrandForm = {
  name: string;
  slug: string;
  tagline: string;
  description: string;
  mission: string;
  parentBrandId: string;
  architectureModel: "master_brand" | "monolithic_sub" | "standalone_brand" | "endorsed_brand";
};
type Props = {
  data: unknown;
  initialBrandSlug?: string;
  onBrandSelected?: (slug: string) => void;
  onCreateBrand?: (input: Record<string, unknown>) => Promise<unknown>;
  onUpdateBrand?: (slug: string, input: Record<string, unknown>) => Promise<unknown>;
  onRefresh?: () => Promise<void>;
};

const views: { id: View; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "assets", label: "Assets" },
  { id: "sources", label: "Sources" },
  { id: "usage", label: "Usage" },
  { id: "review", label: "Review" },
];

const asRecord = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const named = (value: unknown) => {
  const entry = asRecord(value);
  return str(entry.name || entry.display_name || entry.title || entry.role || entry.path || entry.asset_key || entry.id);
};
const listOfAssets = (brand: BrandWorkspaceEntry) => {
  const source = asRecord(brand.assets);
  return asList(Array.isArray(brand.assets) ? brand.assets : source.items);
};
const slugify = (value: string) => value.toLowerCase().trim()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
const emptyForm = (parentBrandId = ""): BrandForm => ({
  name: "",
  slug: "",
  tagline: "",
  description: "",
  mission: "",
  parentBrandId,
  architectureModel: parentBrandId ? "endorsed_brand" : "standalone_brand",
});
const FieldEmpty = ({ title, detail }: { title: string; detail: string }) =>
  <div className="rounded-xl border border-dashed border-border/80 bg-muted/10 p-6">
    <p className="text-[13px] font-medium text-foreground">{title}</p>
    <p className="mt-2 max-w-xl text-[12px] leading-5 text-muted-foreground">{detail}</p>
  </div>;

export function BrandPluginWorkspace({
  data,
  initialBrandSlug,
  onBrandSelected,
  onCreateBrand,
  onUpdateBrand,
  onRefresh,
}: Props) {
  const model = useMemo(() => normalizeBrandWorkspace(data), [data]);
  const [selectedBrandSlug, setSelectedBrandSlug] = useState("");
  const [view, setView] = useState<View>("overview");
  const [themeId, setThemeId] = useState("");
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [form, setForm] = useState<BrandForm>(emptyForm());
  const [slugTouched, setSlugTouched] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

  const activeSlug = model.brands.some(brand => brand.slug === selectedBrandSlug)
    ? selectedBrandSlug
    : model.activeBrandSlug || model.brands[0]?.slug || "";
  const brand = model.brands.find(item => item.slug === activeSlug) ||
    model.brands.find(item => item.id === model.activeBrandId);
  const dataRecord = asRecord(data);
  const assets = brand ? listOfAssets(brand) : [];
  const portfolio = asRecord(dataRecord.portfolio);
  const portfolioGroups = asList(portfolio.groups);
  const portfolioAssets = portfolioGroups.flatMap(group => asList(asRecord(group).assets));
  const production = asList(dataRecord.production);
  const rawSources = asList(dataRecord.sources);
  const connectedSources = rawSources.length ? rawSources : model.connections;
  const sourceEvidence = asList(dataRecord.source_evidence);
  const evidenceSources = brand && asList(brand.sources).length ? asList(brand.sources) : sourceEvidence;
  const contract = asRecord(brand?.contract || dataRecord.contract);
  const variants = asList(brand?.themes).filter(item => str(asRecord(item).id));
  const colors = useMemo(() => brand ? brandColors(brand.colors, themeId) : [], [brand, themeId]);
  const cover = useMemo(() => brand ? renderBrandCoverSvg({
    id: brand.id,
    name: brand.name,
    tagline: brand.tagline || str(contract.tagline || contract.slogan),
    colors: brand.colors,
    themeId,
  }) : null, [brand, themeId, contract]);
  const usage = asRecord(dataRecord.usage);
  const findings = asList(dataRecord.findings).length ? asList(dataRecord.findings) : asList(asRecord(brand).findings);
  const reviewQueue = asList(dataRecord.review_queue).length ? asList(dataRecord.review_queue) : asList(asRecord(brand).reviewQueue);
  const revisions = asList(brand?.contractRevisions).length ? asList(brand?.contractRevisions) : asList(contract.revisions);
  const allAssets = assets.length ? assets : portfolioAssets;
  const totalAssets = Math.max(Number(brand?.assetCount || 0), Number(asRecord(brand?.assets).total || 0), Number(portfolio.totalAssets || 0), allAssets.length);
  const variantCount = allAssets.reduce<number>((total, asset) => total + asList(asRecord(asset).variants).length, 0);
  const parent = model.brands.find(item => item.id === brand?.parentBrandId);
  const contractApproved = brand?.contractStatus === "approved" || str(contract.status).toLowerCase() === "approved";
  const renderAssetCard = (item: unknown, index: number) => {
    const asset = asRecord(item);
    const assetVariants = asList(asset.variants);
    const primary = asRecord(asset.primaryVariant || asset.primary_variant || assetVariants.find(value => asRecord(value).isPrimary || asRecord(value).is_primary));
    const preview = str(asset.previewUrl || asset.preview_url || primary.deliveryUrl || primary.delivery_url || primary.custom_domain_url || primary.public_url);
    const variantLabels = assetVariants.slice(0, 3).map(value => {
      const variant = asRecord(value);
      const format = str(variant.file_format || variant.format || variant.extension || variant.mime_type).split("/").pop() || "file";
      const dimensions = variant.width && variant.height ? ` · ${variant.width}×${variant.height}` : "";
      return format.toUpperCase() + dimensions;
    });
    return <article key={str(asset.id) || index} className="brand-workspace-asset-card">
      <div className="brand-workspace-asset-preview">{preview ? <img src={preview} alt={str(asset.altText || asset.alt_text || asset.title || asset.name)} loading="lazy"/> : <span>{str(asset.family || asset.category || "Asset")}</span>}</div>
      <div className="brand-workspace-asset-copy"><strong>{named(item)}</strong><span>{str(asset.role || asset.category || asset.family || "Unclassified asset")} · {str(asset.version || "version unspecified")}</span><small>{str(asset.asset_key || asset.path || asset.id)}</small>
        <div className="brand-workspace-variant-list">{variantLabels.map((label, variantIndex) => <i key={variantIndex}>{label}</i>)}{assetVariants.length > 3 ? <i>+{assetVariants.length - 3}</i> : null}</div>
      </div>
    </article>;
  };

  useEffect(() => {
    const fromUrl = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("brand") || "";
    const preferred = initialBrandSlug || fromUrl || model.activeBrandSlug || model.brands[0]?.slug || "";
    if (preferred && model.brands.some(item => item.slug === preferred)) setSelectedBrandSlug(preferred);
    else if (!model.brands.some(item => item.slug === selectedBrandSlug)) setSelectedBrandSlug(model.brands[0]?.slug || "");
  }, [initialBrandSlug, model.activeBrandSlug, model.brands]);

  useEffect(() => {
    const onPopState = () => {
      const slug = new URLSearchParams(window.location.search).get("brand") || "";
      if (model.brands.some(item => item.slug === slug)) setSelectedBrandSlug(slug);
    };
    if (typeof window === "undefined") return;
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [model.brands]);

  useEffect(() => {
    setView("overview");
    setThemeId("");
    setFormMode(null);
    setFormError("");
  }, [activeSlug]);

  function selectBrand(slug: string) {
    setSelectedBrandSlug(slug);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (slug) url.searchParams.set("brand", slug);
      else url.searchParams.delete("brand");
      window.history.pushState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    onBrandSelected?.(slug);
  }

  function openCreate() {
    setForm(emptyForm(brand?.id || ""));
    setSlugTouched(false);
    setFormError("");
    setNotice("");
    setFormMode("create");
  }

  function openEdit() {
    if (!brand) return;
    setForm({
      name: brand.name,
      slug: brand.slug,
      tagline: brand.tagline || "",
      description: brand.description || "",
      mission: brand.mission || "",
      parentBrandId: brand.parentBrandId || "",
      architectureModel: (brand.architectureModel || "standalone_brand") as BrandForm["architectureModel"],
    });
    setSlugTouched(true);
    setFormError("");
    setNotice("");
    setFormMode("edit");
  }

  async function saveBrand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setNotice("");
    if (!form.name.trim()) {
      setFormError("A brand name is required.");
      return;
    }
    if (formMode === "create" && (!form.slug.trim() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(form.slug))) {
      setFormError("Use a lowercase, URL-safe brand slug.");
      return;
    }
    setFormBusy(true);
    try {
      if (formMode === "create") {
        if (!onCreateBrand) throw new Error("Brand creation is not available on this host.");
        const result = asRecord(await onCreateBrand({
          name: form.name.trim(),
          displayName: form.name.trim(),
          slug: form.slug.trim(),
          tagline: form.tagline.trim() || null,
          description: form.description.trim() || null,
          mission: form.mission.trim() || null,
          parentBrandId: form.parentBrandId || null,
          architectureModel: form.architectureModel,
        }));
        const created = asRecord(result.brand || result);
        const createdSlug = str(created.slug) || form.slug;
        setFormMode(null);
        setNotice("Brand created in the shared registry.");
        if (createdSlug) selectBrand(createdSlug);
      } else if (formMode === "edit" && brand) {
        if (!onUpdateBrand) throw new Error("Brand editing is not available on this host.");
        await onUpdateBrand(brand.slug, {
          name: form.name.trim(),
          displayName: form.name.trim(),
          tagline: form.tagline.trim() || null,
          description: form.description.trim() || null,
          mission: form.mission.trim() || null,
          parentBrandId: form.parentBrandId || null,
          architectureModel: form.architectureModel,
        });
        setFormMode(null);
        setNotice("Brand identity updated. Its stable slug and links were preserved.");
      }
      await onRefresh?.();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Unable to save brand identity.");
    } finally {
      setFormBusy(false);
    }
  }

  return <section className="space-y-5" aria-label="Brand identities workspace">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h3 className="text-[16px] font-semibold text-foreground">Brand identities</h3>
        <p className="mt-1 max-w-2xl text-[12px] leading-5 text-muted-foreground">
          Each brand keeps its own stable identity, source evidence, assets, tokens and approvals. Shared systems do not merge brand identities.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className="rounded-lg border border-border px-3 py-2 text-[12px] text-muted-foreground">
          {model.brands.length} recorded brand{model.brands.length === 1 ? "" : "s"}
        </span>
        <button type="button" onClick={openCreate} disabled={!onCreateBrand}
          className="rounded-lg bg-primary px-3 py-2 text-[12px] font-medium text-primary-foreground disabled:opacity-50">
          New brand
        </button>
      </div>
    </header>

    {notice ? <p role="status" className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[12px] text-emerald-700 dark:text-emerald-300">{notice}</p> : null}

    {formMode ? <form onSubmit={saveBrand} className="space-y-4 rounded-xl border border-border/80 bg-muted/10 p-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-[14px] font-semibold">{formMode === "create" ? "Create brand identity" : "Edit brand identity"}</h4>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {formMode === "create" ? "Creates a record in the existing brands registry." : "The display name can change without changing this brand's permanent slug."}
          </p>
        </div>
        <button type="button" onClick={() => setFormMode(null)} className="rounded-lg border border-border px-3 py-1.5 text-[11px]">Cancel</button>
      </header>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-[11px] text-muted-foreground">
          Brand name
          <input required maxLength={160} value={form.name} onChange={event => setForm(current => ({
            ...current,
            name: event.target.value,
            slug: formMode === "create" && !slugTouched ? slugify(event.target.value) : current.slug,
          }))} className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground"/>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground">
          Stable slug
          <input required disabled={formMode === "edit"} maxLength={80} value={form.slug} onChange={event => {
            setSlugTouched(true);
            setForm(current => ({ ...current, slug: slugify(event.target.value) }));
          }} className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground disabled:opacity-70"/>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground">
          Parent brand
          <select value={form.parentBrandId} onChange={event => setForm(current => ({ ...current, parentBrandId: event.target.value }))}
            className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground">
            <option value="">No parent</option>
            {model.brands.filter(item => item.id !== brand?.id).map(item =>
              <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground">
          Brand architecture
          <select value={form.architectureModel} onChange={event => setForm(current => ({ ...current, architectureModel: event.target.value as BrandForm["architectureModel"] }))}
            className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground">
            <option value="master_brand">Master brand</option>
            <option value="monolithic_sub">Monolithic sub-brand</option>
            <option value="standalone_brand">Standalone brand</option>
            <option value="endorsed_brand">Endorsed brand</option>
          </select>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground sm:col-span-2">
          Tagline
          <input maxLength={240} value={form.tagline} onChange={event => setForm(current => ({ ...current, tagline: event.target.value }))}
            className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground"/>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground sm:col-span-2">
          Description
          <textarea rows={3} maxLength={2000} value={form.description} onChange={event => setForm(current => ({ ...current, description: event.target.value }))}
            className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground"/>
        </label>
        <label className="space-y-1 text-[11px] text-muted-foreground sm:col-span-2">
          Mission
          <textarea rows={3} maxLength={2000} value={form.mission} onChange={event => setForm(current => ({ ...current, mission: event.target.value }))}
            className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[13px] text-foreground"/>
        </label>
      </div>
      {formMode === "edit" ? <p className="text-[10px] text-muted-foreground">Permanent URL identity: {brand?.slug}. Renaming the brand does not alter asset relationships or deep links.</p> : null}
      {formError ? <p role="alert" className="text-[11px] text-[var(--settings-danger-ink)]">{formError}</p> : null}
      <button type="submit" disabled={formBusy || (formMode === "create" ? !onCreateBrand : !onUpdateBrand)}
        className="rounded-lg bg-primary px-4 py-2 text-[12px] font-medium text-primary-foreground disabled:opacity-50">
        {formBusy ? "Saving…" : formMode === "create" ? "Create brand" : "Save identity"}
      </button>
    </form> : null}

    {!brand ? <FieldEmpty title="No recorded brand identity" detail="Create a brand record or connect the Brand workspace to inspect the existing registry. This workspace will not invent a logo, palette or approved contract."/> : <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/10 p-3">
        <label className="flex min-w-0 items-center gap-3 text-[12px]">
          <span className="text-muted-foreground">Brand</span>
          <select aria-label="Select brand identity" value={activeSlug} onChange={event => selectBrand(event.target.value)}
            className="min-w-[165px] max-w-[280px] rounded-lg border border-border bg-background px-3 py-2 text-foreground">
            {model.brands.map(item => <option key={item.id} value={item.slug}>{item.name || item.id}</option>)}
          </select>
        </label>
        <div className="flex items-center gap-2">
          <span className="rounded-lg border border-border px-3 py-2 text-[11px] text-muted-foreground">
            {contractApproved ? "Approved BrandContract" : "Registry record · " + (brand.contractStatus || "no approved contract")}
          </span>
          <button type="button" onClick={openEdit} disabled={!onUpdateBrand}
            className="rounded-lg border border-border px-3 py-2 text-[11px] hover:bg-muted disabled:opacity-50">Edit identity</button>
        </div>
      </div>
      <nav aria-label="Brand workspace sections" className="flex flex-wrap gap-2 border-b border-border/70 pb-3">
        {views.map(item => <button type="button" key={item.id} onClick={() => setView(item.id)} aria-current={view === item.id ? "page" : undefined}
          className={view === item.id
            ? "rounded-lg border border-border bg-muted px-3 py-2 text-[12px] font-medium text-foreground"
            : "rounded-lg border border-transparent px-3 py-2 text-[12px] text-muted-foreground hover:border-border/70 hover:text-foreground"}>
          {item.label}
        </button>)}
      </nav>

      {view === "overview" && <div className="space-y-5">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,.85fr)]">
          <div className="brand-workspace-cover-panel">
            {cover ? <img className="block aspect-video w-full object-cover" src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(cover)} alt={brand.name + " token-derived cover"} /> :
              <div className="brand-workspace-cover-empty">
                <div className="brand-workspace-cover-meta"><span>BRAND IDENTITY / {brand.slug}</span><span>{contractApproved ? "APPROVED" : str(brand.contractStatus || "NOT DEFINED").toUpperCase()}</span></div>
                <div className="brand-workspace-cover-copy"><strong>{brand.name}</strong><p>{brand.tagline || brand.description || "Identity preview pending approved color roles and a verified contrast pair."}</p></div>
                <div className="brand-workspace-cover-foot"><span>{colors.length} recorded color roles</span><span>{totalAssets} assets in registry</span></div>
              </div>}
            <p className="brand-workspace-cover-caption">{cover ? "Token-derived preview · not a published asset or replacement for an approved cover" : "No placeholder mark is generated. This is an identity status preview until approved tokens are available; no logo is implied."}</p>
          </div>
          <div className="brand-workspace-identity-card">
            <div className="brand-workspace-identity-heading"><div><span>Selected identity</span><h4>{brand.name || brand.id}</h4></div><span className={"brand-workspace-status " + (contractApproved ? "is-approved" : "is-pending")}>{contractApproved ? "Approved contract" : "Contract " + (brand.contractStatus || "not defined")}</span></div>
            <p className="brand-workspace-slug">/{brand.slug}</p>
            {brand.tagline ? <p className="text-[12px] font-medium text-foreground">{brand.tagline}</p> : null}
            {brand.description ? <p className="text-[12px] leading-5 text-muted-foreground">{brand.description}</p> : null}
            <dl className="brand-workspace-metrics">
              <div><dt>Assets</dt><dd>{totalAssets}</dd></div>
              <div><dt>Variants</dt><dd>{variantCount}</dd></div>
              <div><dt>Connected sources</dt><dd>{connectedSources.length}</dd></div>
              <div><dt>Evidence records</dt><dd>{evidenceSources.length}</dd></div>
              <div><dt>Contract revisions</dt><dd>{revisions.length}</dd></div>
            </dl>
            <div className="brand-workspace-identity-meta"><span>Architecture · {brand.architectureModel || "Not specified"}</span><span>Parent · {parent?.name || "None"}</span></div>
            {brand.mission ? <p className="border-t border-border/70 pt-3 text-[12px] leading-5 text-muted-foreground">{brand.mission}</p> : null}
            {variants.length ? <label className="block space-y-1 pt-2 text-[11px] text-muted-foreground">Preview variant
              <select value={themeId} onChange={event => setThemeId(event.target.value)} className="block w-full rounded-lg border border-border bg-background px-3 py-2 text-[12px] text-foreground">
                <option value="">Default source values</option>
                {variants.map(item => <option key={str(asRecord(item).id)} value={str(asRecord(item).id)}>{named(item)}</option>)}
              </select>
            </label> : null}
          </div>
        </div>

        {colors.length ? <section aria-label="Brand color roles" className="space-y-3">
          <div className="flex items-center justify-between gap-3"><div><h4 className="text-[13px] font-semibold">Recorded color roles</h4><p className="mt-1 text-[11px] text-muted-foreground">Source-backed values available to this identity.</p></div><button type="button" onClick={() => setView("review")} className="brand-workspace-text-link">Review provenance</button></div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {colors.map(item => <article key={item.name} className="overflow-hidden rounded-lg border border-border/70">
              <div className="h-16 brand-workspace-swatch" style={{ "--brand-swatch-color": item.value } as CSSProperties} aria-label={item.name + " color sample"}/>
              <div className="space-y-1 px-3 py-2"><p className="text-[12px] font-medium">{item.name}</p><p className="break-all text-[11px] text-muted-foreground">{item.sourceValue}</p>{item.usage && <p className="text-[11px] text-muted-foreground">{item.usage}</p>}</div>
            </article>)}
          </div>
        </section> : <FieldEmpty title="No verified palette recorded" detail="A brand record does not automatically create color tokens. Add source-backed colors to its theme or approved BrandContract."/>}

        {portfolioGroups.length ? <section className="space-y-3">
          <div className="flex items-center justify-between gap-3"><div><h4 className="text-[13px] font-semibold">Identity portfolio</h4><p className="mt-1 text-[11px] text-muted-foreground">Asset families grouped from the existing registry.</p></div><button type="button" onClick={() => setView("assets")} className="brand-workspace-text-link">Open portfolio</button></div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {portfolioGroups.slice(0, 4).map((group, index) => {
              const item = asRecord(group);
              const groupAssets = asList(item.assets);
              const first = asRecord(groupAssets[0]);
              const preview = str(first.previewUrl || first.preview_url || asRecord(first.primaryVariant).deliveryUrl || asRecord(first.primaryVariant).delivery_url);
              return <button type="button" key={str(item.id || item.key) || index} onClick={() => setView("assets")} className="brand-workspace-portfolio-group">
                <span className="brand-workspace-portfolio-preview">{preview ? <img src={preview} alt=""/> : <span>{str(item.label || item.name || item.category || "Asset family")}</span>}</span>
                <span className="brand-workspace-portfolio-copy"><strong>{str(item.label || item.name || item.category || "Asset family")}</strong><small>{Number(item.count || item.total || groupAssets.length)} assets</small></span>
              </button>;
            })}
          </div>
        </section> : null}

        {production.length ? <section className="space-y-3">
          <div><h4 className="text-[13px] font-semibold">Production surfaces</h4><p className="mt-1 text-[11px] text-muted-foreground">Open the existing tools that create and apply this identity. Availability reflects the registered production catalog.</p></div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {production.map((entry, index) => {
              const item = asRecord(entry);
              const href = str(item.href);
              const title = str(item.name || item.title || item.surface || "Production tool");
              const detail = str(item.detail || item.description || item.reason);
              const status = str(item.status || item.state || "registered");
              const card = <><span className="brand-workspace-production-top"><small>{str(item.category || item.kind || "CREATIVE TOOL")}</small><span>{status}</span></span><strong>{title}</strong><p>{detail}</p><span className="brand-workspace-production-action">{href ? "Open tool" : "Capability information"}</span></>;
              return href ? <a key={str(item.id || item.tool) || index} href={href} className="brand-workspace-production-card">{card}</a> : <article key={str(item.id || item.tool) || index} className="brand-workspace-production-card is-static">{card}</article>;
            })}
          </div>
        </section> : null}
      </div>}

      {view === "assets" && <div className="space-y-5">
        <header className="flex flex-wrap items-end justify-between gap-3"><div><h4 className="text-[13px] font-semibold">Identity portfolio</h4><p className="mt-1 text-[11px] text-muted-foreground">Grouped asset families, primary previews and registered export variants.</p></div><span className="text-[11px] text-muted-foreground">{totalAssets} assets · {variantCount} variants</span></header>
        {portfolioGroups.some(group => asList(asRecord(group).assets).length) ? portfolioGroups.map((group, groupIndex) => {
          const item = asRecord(group);
          const groupAssets = asList(item.assets);
          if (!groupAssets.length) return null;
          return <section key={str(item.id || item.key) || groupIndex} className="space-y-3">
            <div className="flex items-center justify-between gap-3 border-b border-border/70 pb-2"><div><h5 className="text-[12px] font-semibold">{str(item.label || item.name || item.category || "Asset family")}</h5>{item.description ? <p className="mt-1 text-[10px] text-muted-foreground">{str(item.description)}</p> : null}</div><span className="text-[10px] text-muted-foreground">{Number(item.count || item.total || groupAssets.length)} assets</span></div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{groupAssets.map(renderAssetCard)}</div>
          </section>;
        }) : assets.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{assets.map(renderAssetCard)}</div> : <FieldEmpty title="No assets registered for this brand" detail="The registry is account-scoped. Assets from another account or an unmatched brand slug are not presented as belonging to this brand."/>}
      </div>}

      {view === "sources" && <div className="space-y-5">
        <section className="space-y-3">
          <div><h4 className="text-[13px] font-semibold">Connected sources</h4><p className="mt-1 text-[11px] text-muted-foreground">Authorized provider connections available to the current workspace. A connection is not automatically brand evidence.</p></div>
          {connectedSources.length ? <div className="grid gap-3 sm:grid-cols-2">{connectedSources.map((item, index) => {
            const source = asRecord(item);
            return <article key={str(source.id) || index} className="rounded-xl border border-border/70 bg-card p-4">
              <div className="flex items-start justify-between gap-3"><p className="text-[12px] font-medium">{str(source.provider || source.source || source.name || source.id) || "Authorized source"}</p><span className="brand-workspace-status is-pending">{str(source.status || "status not provided")}</span></div>
              <p className="mt-1 text-[11px] text-muted-foreground">{str(source.kind || source.connectionKind || source.connection_kind || "Provider connection")}</p>
              {source.resource ? <p className="mt-2 break-all text-[11px] text-muted-foreground">{str(source.resource)}</p> : null}
            </article>;
          })}</div> : <FieldEmpty title="No connected providers returned" detail="Connect a provider before asking AgentSam to inspect its repositories or files for brand evidence."/>}
        </section>
        <section className="space-y-3">
          <div><h4 className="text-[13px] font-semibold">Brand evidence</h4><p className="mt-1 text-[11px] text-muted-foreground">Sources explicitly attached to this identity or its BrandContract.</p></div>
          {evidenceSources.length ? <div className="grid gap-3 sm:grid-cols-2">{evidenceSources.map((item, index) => {
            const source = asRecord(item);
            return <article key={str(source.id || source.source_ref || source.uri) || index} className="rounded-xl border border-border/70 p-4">
              <p className="text-[12px] font-medium">{str(source.title || source.name || source.label || source.source) || "Evidence record"}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{str(source.kind || source.type || source.evidence_type || "Source evidence")} · {str(source.status || "unreviewed")}</p>
              {source.uri || source.url || source.reference ? <p className="mt-2 break-all text-[11px] text-muted-foreground">{str(source.uri || source.url || source.reference)}</p> : null}
              {source.summary || source.note ? <p className="mt-2 text-[11px] leading-5 text-muted-foreground">{str(source.summary || source.note)}</p> : null}
            </article>;
          })}</div> : <FieldEmpty title="No evidence attached to this brand" detail="A connected GitHub or Google Drive account is not proof of a brand decision. Attach the specific source material and review its provenance."/>}
        </section>
      </div>}

      {view === "usage" && <div className="space-y-3">
        <h4 className="text-[13px] font-semibold">Brand usage</h4>
        {usage.available ? <div className="grid gap-3 sm:grid-cols-2">
          <article className="rounded-xl border border-border/70 p-4"><p className="text-[11px] text-muted-foreground">Color references</p><p className="text-xl font-semibold">{Number(usage.color_references || 0)}</p></article>
          <article className="rounded-xl border border-border/70 p-4"><p className="text-[11px] text-muted-foreground">Typography references</p><p className="text-xl font-semibold">{Number(usage.typography_references || 0)}</p></article>
          {asList(usage.references).map((item, index) => <article key={index} className="rounded-xl border border-border/70 p-3 text-[12px]">
            <p className="font-medium">{str(asRecord(item).value)}</p><p className="mt-1 text-[10px] text-muted-foreground">{str(asRecord(item).kind)} · {Number(asRecord(item).occurrences || 0)} occurrences</p>
          </article>)}
        </div> : <FieldEmpty title="Usage evidence not yet scanned" detail={str(usage.reason) || "Registry assets are available, but repository and published-site usage requires an explicit scan."}/>}
      </div>}

      {view === "review" && <div className="space-y-4">
        <article className="space-y-3 rounded-xl border border-border/70 p-4">
          <h4 className="text-[13px] font-semibold">Identity review</h4>
          <p className="text-[12px] text-muted-foreground">Registry status: {brand.status}. BrandContract: {brand.contractStatus || "not defined"}. Registry metadata is not an approved contract.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-border/70 p-3 text-[12px]">Stable identity: {brand.id} · {brand.slug}</div>
            <div className="rounded-lg border border-border/70 p-3 text-[12px]">Last updated: {str(brand.lastChange) || "Not provided"}</div>
          </div>
          {revisions.length ? <section className="space-y-2">
            <h5 className="text-[12px] font-semibold">BrandContract history</h5>
            {revisions.map((item, index) => {
              const revision = asRecord(item);
              return <article key={str(revision.id) || index} className="rounded-lg border border-border/70 p-3 text-[11px]">
                <div className="flex flex-wrap justify-between gap-2"><strong>{str(revision.status || "revision")}</strong><span className="text-muted-foreground">{str(revision.updated_at || revision.created_at)}</span></div>
                <p className="mt-1 text-muted-foreground">Schema {str(revision.schema_version || "unspecified")} · {str(revision.id)}</p>
              </article>;
            })}
          </section> : <FieldEmpty title="No brand-specific contract revisions" detail="Legacy workspace-only contracts remain unassigned; they are not silently attached to this brand."/>}
          <details className="rounded-lg border border-border/70 p-3">
            <summary className="cursor-pointer text-[12px] font-medium">Inspect source contract</summary>
            <pre className="mt-3 max-h-[500px] overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-muted-foreground">{JSON.stringify(contract, null, 2)}</pre>
          </details>
        </article>
        {findings.length ? <section className="space-y-2"><h4 className="text-[13px] font-semibold">Evidence findings</h4>
          {findings.map((item, index) => <article key={index} className="rounded-lg border border-border/70 p-3 text-[11px]">
            <p className="font-medium">{str(asRecord(item).title || asRecord(item).kind)}</p>
            <p className="mt-1 text-muted-foreground">{str(asRecord(item).detail)}</p>
          </article>)}
        </section> : null}
        {reviewQueue.length ? <section className="space-y-2"><h4 className="text-[13px] font-semibold">Review queue</h4>
          {reviewQueue.map((item, index) => <article key={index} className="rounded-lg border border-border/70 p-3 text-[11px]">
            <p className="font-medium">{str(asRecord(item).title)}</p>
            <p className="mt-1 text-muted-foreground">{str(asRecord(item).detail)}</p>
          </article>)}
        </section> : null}
        {model.unmatchedAssetSlugs.length ? <section className="space-y-2"><h4 className="text-[13px] font-semibold">Unmatched asset slugs</h4>
          {model.unmatchedAssetSlugs.map((item, index) => <article key={index} className="rounded-lg border border-amber-500/25 p-3 text-[11px]">
            <p className="font-medium">{str(asRecord(item).brandSlug || asRecord(item).brand_slug)}</p>
            <p className="mt-1 text-muted-foreground">{Number(asRecord(item).assetCount || asRecord(item).asset_count || 0)} assets have no matching brands registry row.</p>
          </article>)}
        </section> : null}
        {model.warnings.map((warning, index) => <p key={index} className="text-[11px] text-muted-foreground">{warning}</p>)}
      </div>}
    </>}
  </section>;
}
