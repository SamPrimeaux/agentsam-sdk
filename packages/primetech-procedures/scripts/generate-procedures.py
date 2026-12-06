import json
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "procedures"
colorway_ids = ["technical-slate","lagoon","industrial-ember","alloy-blue","prime-electric","prime-spectrum","reverse","core-mono"]
string = {"type":"string","minLength":1,"maxLength":240}
brand = {"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"}
hexcolor = {"type":"string","pattern":"^#[0-9a-fA-F]{6}$"}
output = {"type":"object","properties":{"ok":{"type":"boolean"}},"required":["ok"],"additionalProperties":True}
colorway = {
    "type":"object","required":["id","foreground","background"],
    "properties":{
        "id":{"type":"string","enum":colorway_ids},
        "foreground":{"type":"string","pattern":"^#[0-9a-fA-F]{3,8}$"},
        "background":{"type":"string","pattern":"^#[0-9a-fA-F]{3,8}$"}
    },"additionalProperties":False
}
schemas = {
"primetech.iconset.build": {
    "required":["brand","colorways"],
    "properties":{"brand":brand,"markPath":string,"outputDir":string,"fontPath":string,"boardTitle":{"type":"string","maxLength":120},"shapes":{"type":"array","minItems":1,"maxItems":4,"items":{"type":"string","enum":["bare","circle","squircle","square"]}},"sizes":{"type":"array","minItems":1,"maxItems":12,"items":{"type":"integer","minimum":16,"maximum":4096}},"colorways":{"type":"array","minItems":1,"maxItems":24,"items":{"type":"object","required":["id"],"properties":{"id":brand,"label":{"type":"string","maxLength":60},"caption":{"type":"string","maxLength":120},"background":hexcolor,"foreground":hexcolor,"facets":{"type":"array","minItems":1,"maxItems":12,"items":hexcolor},"markInset":{"type":"number","minimum":0.05,"maximum":0.35}},"additionalProperties":False}}}
},
"primetech.sheet.render": {
    "required":["name","title","rows","fontPath"],
    "properties":{"name":brand,"title":{"type":"string","maxLength":120},"subtitle":{"type":"string","maxLength":200},"footer":{"type":"string","maxLength":300},"fontPath":string,"outputDir":string,"cell":{"type":"integer","minimum":48,"maximum":400},"theme":{"type":"object"},"columns":{"type":"array","maxItems":8,"items":{"type":"object","properties":{"label":{"type":"string","maxLength":60},"caption":{"type":"string","maxLength":80}},"additionalProperties":False}},"rows":{"type":"array","minItems":1,"maxItems":40,"items":{"type":"object","required":["cells"],"properties":{"label":{"type":"string","maxLength":80},"caption":{"type":"string","maxLength":120},"cells":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","required":["path"],"properties":{"path":string,"backdrop":{"type":"string","maxLength":16}},"additionalProperties":False}}},"additionalProperties":False}}}
},
"primetech.companion.plan": {
    "required":["spec"],
    "properties":{"companionDir":string,"spec":{"type":"object","required":["id","species","role","personality"],"properties":{"id":brand,"name":{"type":"string","maxLength":60},"species":{"type":"string","maxLength":80},"role":{"type":"string","maxLength":100},"personality":{"type":"string","maxLength":240},"tagline":{"type":"string","maxLength":320},"appearance":{"type":"string","maxLength":600},"referencePath":string,"heroPath":string,"traits":{"type":"array","maxItems":8,"items":{"type":"string","maxLength":40}},"useCases":{"type":"array","maxItems":6,"items":{"type":"string","maxLength":40}},"contexts":{"type":"array","maxItems":6,"items":{"type":"string","maxLength":40}},"frame":{"type":"object","properties":{"size":{"type":"integer","minimum":64,"maximum":2048},"perState":{"type":"integer","minimum":1,"maximum":24}},"additionalProperties":False},"states":{"type":"array","maxItems":24,"items":{"type":"object","required":["id"],"properties":{"id":brand,"label":{"type":"string","maxLength":40},"description":{"type":"string","maxLength":200}},"additionalProperties":False}}},"additionalProperties":False}}
},
"primetech.companion.slice": {
    "required":["state","sourcePath"],
    "properties":{"id":brand,"companionDir":string,"state":brand,"sourcePath":string,"cols":{"type":"integer","minimum":1,"maximum":24},"rows":{"type":"integer","minimum":1,"maximum":24},"inset":{"type":"integer","minimum":0,"maximum":200},"tolerance":{"type":"integer","minimum":1,"maximum":120},"margin":{"type":"number","minimum":0,"maximum":0.3},"align":{"type":"string","enum":["bottom","center"]},"scale":{"type":"number","minimum":0.01,"maximum":20}}
},
"primetech.companion.validate": {
    "required":[],
    "properties":{"id":brand,"companionDir":string,"driftTolerance":{"type":"number","minimum":0.01,"maximum":0.5}}
},
"primetech.companion.sheet": {
    "required":["fontPath"],
    "properties":{"id":brand,"companionDir":string,"fontPath":string,"brandLine":{"type":"string","maxLength":80},"theme":{"type":"object"},"outputDir":string}
},
"primetech.lockup.build": {
    "required":["brand"],
    "properties":{"brand":brand,"layout":{"type":"string","enum":["horizontal","stacked"]},"markPath":string,"wordmarkPath":string,"gap":{"type":"number","minimum":0,"maximum":1},"wordmarkScale":{"type":"number","minimum":0.1,"maximum":1},"outputDir":string}
},
"primetech.brand.export": {
    "required":["brand"],
    "properties":{"brand":brand,"markPath":string,"lockupPath":string,"background":hexcolor,"darkBackground":hexcolor,"monoDark":hexcolor,"monoLight":hexcolor,"outputDir":string}
},
"primetech.raster.transform": {
    "required":["sourcePath","operations"],
    "properties":{"sourcePath":string,"outputPath":string,"format":{"type":"string","enum":["png","webp","jpeg"]},"quality":{"type":"integer","minimum":40,"maximum":100},"operations":{"type":"array","minItems":1,"maxItems":12,"items":{"type":"object","required":["op"],"properties":{"op":{"type":"string","enum":["trim","resize","pad","square","flatten","removeBackground","recolor"]}},"additionalProperties":True}}}
},
"primetech.layout.render": {
    "required":["name","document","formats"],
    "properties":{"name":brand,"fontPath":string,"outputDir":string,"formats":{"type":"array","minItems":1,"maxItems":12,"items":{"type":["string","object"]}},"document":{"type":"object","required":["layers"],"properties":{"background":hexcolor,"layers":{"type":"array","minItems":1,"maxItems":60,"items":{"type":"object","required":["type","box"],"properties":{"id":{"type":"string"},"type":{"type":"string","enum":["rect","text","svg","image"]},"box":{"type":"object","required":["x","y","w","h"],"properties":{"x":{"type":"number","minimum":0,"maximum":1},"y":{"type":"number","minimum":0,"maximum":1},"w":{"type":"number","minimum":0.001,"maximum":1},"h":{"type":"number","minimum":0.001,"maximum":1}},"additionalProperties":False}},"additionalProperties":True}},"variants":{"type":"object"}},"additionalProperties":False}}
},
"primetech.mark.propose": {
    "required":["brand","candidates"],
    "properties":{"brand":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"},"candidates":{"type":"array","minItems":1,"maxItems":12,"items":{"type":"object","required":["svg"],"properties":{"id":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"},"label":{"type":"string","maxLength":120},"svg":{"type":"string","maxLength":524288}},"additionalProperties":False}},"referencePath":string,"outputDir":string}
},
"primetech.mark.select": {
    "required":["brand","proposalDir","candidateId"],
    "properties":{"brand":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"},"proposalDir":string,"candidateId":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"},"acceptReview":{"type":"boolean"},"brandDir":string}
},
"primetech.wordmark.build": {
    "required":["brand","text","fontPath"],
    "properties":{"brand":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,79}$"},"text":{"type":"string","minLength":1,"maxLength":80},"fontPath":string,"letterSpacing":{"type":"number","minimum":-0.2,"maximum":1},"outputDir":string}
},
"primetech.svg.prepare": {
    "required":["sourceSvgPath"],
    "properties":{"sourceSvgPath":string,"outputDir":string,"padding":{"type":"number","minimum":0,"maximum":0.4},"square":{"type":"boolean"}}
},
"primetech.icon-family.build": {
    "required":["sourceSvgPath","colorways"],
    "properties":{
        "sourceSvgPath":string,"outputDir":string,
        "colorways":{"type":"array","minItems":8,"maxItems":8,"items":colorway},
        "sizes":{"type":"array","minItems":1,"maxItems":12,"items":{"type":"integer","minimum":16,"maximum":4096}}
    }
},
"primetech.typeface.package": {
    "required":["sourcePath"],
    "properties":{"sourcePath":string,"outputDir":string,"licenseText":{"type":"string","maxLength":20000},"specimenText":{"type":"string","maxLength":4000}}
},
"primetech.sprite-atlas.build": {
    "required":["framePaths"],
    "properties":{
        "framePaths":{"type":"array","minItems":1,"maxItems":256,"items":string},
        "outputDir":string,"columns":{"type":"integer","minimum":1,"maximum":32},
        "cellWidth":{"type":"integer","minimum":1,"maximum":4096},"cellHeight":{"type":"integer","minimum":1,"maximum":4096},
        "padding":{"type":"integer","minimum":0,"maximum":128},"fps":{"type":"integer","minimum":1,"maximum":60},"loop":{"type":"boolean"}
    }
},
"primetech.visuals.compare": {
    "required":["referencePath","renderedPath"],
    "properties":{
        "referencePath":string,"renderedPath":string,"outputDir":string,
        "pixelThreshold":{"type":"integer","minimum":1,"maximum":255},
        "maxMeanAbsoluteError":{"type":"number","minimum":0,"maximum":255},
        "maxChangedPixelRatio":{"type":"number","minimum":0,"maximum":1}
    }
},
"primetech.visual-qa.responsive": {
    "required":[],
    "properties":{
        "baseUrl":{"type":"string","pattern":"^https?://","maxLength":2048},
        "workflowId":{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{1,79}$"},
        "workflowCollectionPath":string,
        "workflow":{"type":"object","additionalProperties":True},
        "targetPreset":{"type":"string","minLength":1,"maxLength":80},
        "routes":{"type":"array","maxItems":80,"items":{"type":"object","additionalProperties":True}},
        "deviceProfileIds":{"type":"array","maxItems":24,"uniqueItems":True,"items":{"type":"string","minLength":1,"maxLength":80}},
        "assertions":{"type":"object","additionalProperties":True},
        "storageStatePath":string,"outputDir":string,"baselineDir":string,
        "browserName":{"type":"string","enum":["chromium","firefox","webkit"]},
        "browserExecutablePath":string,"headless":{"type":"boolean"},"fullPage":{"type":"boolean"},
        "timeoutMs":{"type":"integer","minimum":1000,"maximum":120000},
        "settleMs":{"type":"integer","minimum":0,"maximum":5000},
        "locale":{"type":"string","minLength":2,"maxLength":32},
        "colorScheme":{"type":"string","enum":["light","dark","no-preference"]},
        "extraHTTPHeaders":{"type":"object","additionalProperties":True}
    }
},
"primetech.design-system.package": {
    "required":["tokensPath"],
    "properties":{"tokensPath":string,"outputDir":string,"projectName":{"type":"string","minLength":1,"maxLength":160}}
},
"primetech.assets.package": {
    "required":["assetPaths"],
    "properties":{
        "assetPaths":{"type":"array","minItems":1,"maxItems":512,"items":string},
        "outputDir":string,"packageName":{"type":"string","minLength":1,"maxLength":120}
    }
},
"primetech.ebook.package": {
    "required":["sourcePath"],
    "properties":{"sourcePath":string,"outputDir":string}
},
"primetech.production-board.manage": {
    "required":["action"],
    "properties":{
        "action":{"type":"string","enum":["create","get","list","begin","complete","fail","resume"]},
        "title":{"type":"string","minLength":1,"maxLength":160},
        "objective":{"type":"string","minLength":1,"maxLength":1200},
        "brief":{"type":"string","maxLength":12000},
        "projectId":{"type":["string","null"],"maxLength":160},
        "tags":{"type":"array","maxItems":32,"items":{"type":"string","maxLength":48}},
        "boardId":{"type":"string","pattern":"^ptb_[a-f0-9]{24}$"},
        "generationId":{"type":"string","minLength":1,"maxLength":160},
        "idempotencyKey":{"type":"string","minLength":1,"maxLength":200},
        "kind":{"type":"string","pattern":"^[a-z][a-z0-9_.-]{1,79}$"},
        "generationBrief":{"type":"string","minLength":1,"maxLength":8000},
        "prompt":{"type":"string","maxLength":12000},
        "sourceRefs":{"type":"array","maxItems":64,"items":{"type":"string","maxLength":1024}},
        "artifacts":{"type":"array","maxItems":256,"items":{"type":"object","additionalProperties":True}},
        "quality":{"type":"object","additionalProperties":True},
        "error":{"type":"object","required":["code"],"properties":{"code":{"type":"string","minLength":1,"maxLength":120},"message":{"type":"string","maxLength":1000}},"additionalProperties":False},
        "retryable":{"type":"boolean"},"expectedRevision":{"type":"integer","minimum":1}
    }
}
}
summaries = {
"primetech.iconset.build":"Build a full icon set from one master mark: any number of colorways with a color per facet, bare, circle, squircle and square shapes, SVG and PNG sizes, optional labeled board.",
"primetech.sheet.render":"Render a labeled grid board from data (title, columns, rows of images with checker or colored backdrops) with outlined text from a project font.",
"primetech.companion.plan":"Write the canonical companion spec with exact frame filenames and consistent per-state generation prompts.",
"primetech.companion.slice":"Cut a generated animation strip or grid for one state into named, transparent, uniformly scaled, ground-aligned frames.",
"primetech.companion.validate":"Validate companion frames for presence, size, transparency, margins and position or scale drift, with a written record.",
"primetech.companion.sheet":"Render the companion production sheet (profile, traits, metadata, naming, state-by-frame map) from its spec and frames.",
"primetech.lockup.build":"Compose the brand mark and wordmark into a horizontal or stacked lockup SVG with controlled proportions.",
"primetech.brand.export":"Produce favicons, ICO, app and maskable icons, social avatar and banners, OG images, mono variants, a head snippet and PWA icon manifest from the brand mark.",
"primetech.raster.transform":"Apply ordered deterministic edits to a raster (background removal that keeps interior areas, trim, pad, square, resize, flatten, recolor) into a new file; the source is never modified.",
"primetech.layout.render":"Render one design document to many formats at once (social posts, banners, OG, thumbnails) with outlined auto-fitted text, fitted artwork and per-format overrides.",
"primetech.mark.propose":"Compare several candidate logo or icon SVGs side by side on light and dark and at 32px and 16px after sanitizing each; use when no brand master exists.",
"primetech.mark.select":"Promote one proposed candidate to the brand mark with provenance, review status and previous-mark checksum.",
"primetech.wordmark.build":"Outline brand text with a project font into a real vector wordmark and prepare it; works with no existing art.",
"primetech.svg.prepare":"Sanitize, optimize and fit an SVG master (including AI-generated marks) to a clean centered viewBox with palette contrast and 16px legibility evidence, without altering the source.",
"primetech.icon-family.build":"Build a verified icon family from an approved SVG master with three shapes, eight colorways, raster sizes and source checksums.",
"primetech.typeface.package":"Validate Typeface Studio glyph geometry and produce a verified static TTF, source package and specimen.",
"primetech.sprite-atlas.build":"Pack ordered character or pet frames into a transparent sprite atlas with frame metadata and preview.",
"primetech.visuals.compare":"Compare reference and rendered images and write diff, overlay, metrics and evidence report.",
"primetech.visual-qa.responsive":"Run a configurable Playwright viewport matrix with responsive geometry, accessibility, interaction, visual-baseline and screenshot evidence.",
"primetech.design-system.package":"Validate design tokens, calculate contrast and package CSS variables and documentation.",
"primetech.assets.package":"Package approved creative assets with source hashes, metadata and delivery manifest.",
"primetech.ebook.package":"Build and validate an EPUB 3 archive with navigation, preview and source provenance.",
"primetech.production-board.manage":"Manage a revisioned creative production board and resumable generation receipts."
}
for operation, schema in schemas.items():
    directory = root / operation
    directory.mkdir(parents=True, exist_ok=True)
    manifest = {
        "schema":"inneranimalmedia.primetech.procedure.v1",
        "id":operation,
        "version":"1.0.0",
        "summary":summaries[operation],
        "effect":"project_write",
        "capabilities":[operation],
        "runtime":{"kind":"sam_operation","operation":operation},
        "input_schema":{"type":"object",**schema,"additionalProperties":False},
        "output_schema":output,
        "verification":{"kind":"output_schema"},
        "flags":{"network":operation == "primetech.visual-qa.responsive","physical_hardware":False,"requires_operator_review":True}
    }
    (directory / "procedure.json").write_text(json.dumps(manifest,indent=2)+"\n")
print(json.dumps({"count":len(schemas),"procedures":list(schemas)},indent=2))
