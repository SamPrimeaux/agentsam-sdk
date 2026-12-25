# Residential development through existing CAD/BIM machinery

Use this reference for CAD execution within a complete house or substantial building project.
Route lifecycle coordination through the existing `agentsam-arch-orchestrate` skill and its discipline skills. It defines the workflow,
not new runtime operations. Do not create parallel AEC storage, a second queue, or infer authority
from a skill manifest. Keep the revisioned `cad.project.v2` document, source IFC and native model
authorities explicit. Use the Semantic BIM and IFC skill for IFC exchange and model requirements.

## Intake and site feasibility

Record owner requirements, parcel or site survey, jurisdiction, coordinate reference system, units,
room program, target area, accessibility needs and budget assumptions. Distinguish confirmed inputs
from provisional assumptions. When no parcel is known, make a labeled concept only. Research zoning,
setbacks, flood, drainage, terrain, utilities and relevant adopted codes against dated authoritative
sources. Candidate providers include local GIS, FEMA, USGS and USDA; public data is not a boundary
survey, geotechnical report or permit decision. Do not infer precise site dimensions.

## Model-to-delivery stages

| Stage | Route | Evidence / gate |
|---|---|---|
| Concept | Existing project contract, architecture module; propose alternatives | Room program, adjacencies, explicit units, owner selection |
| Author | Discover project tools; validate, save and reopen revision; apply supported edits | Revision, canonical content hash, unchanged source |
| Geometry | Registered Blender/OCCT or authorized host job; inspect before rendering/export | Dimensions, openings, units, topology, source/output hash chain |
| BIM exchange | Inspect/validate/diff/edit real IFC via semantic skill | Full inventory, GlobalIds, comparison scope, schema, independent reopen |
| Coordination | Engineer-supplied structural, plumbing, electrical and HVAC sources | Source versions, clashes and unresolved interfaces; no agent certification |
| Analysis | Authorized installed GIS, constraint solver, clash/energy or quantity tool if available | Input assumptions, algorithm/version, outputs and limitations |
| Deliverables | Discover existing production operations; build/render/export only where advertised | Drawing scales, model revision, file hashes, independent inspection |
| Construction | Compare approved source revisions and actual field evidence | Review records, RFIs, change records, inspection results and as-built evidence |

`cad.house_baseline` is a bounded model/preview workflow, not a complete house authoring engine.
The architecture module is a portable contract; not every entity or domain module has an engine.
Do not use a Blender mesh, OCCT geometric IFC4 export or the rectangular-building proof as a substitute
for a semantic multi-discipline model.

## Capability gap triage

Use `agentsam sam list` and `agentsam sam describe cad.bim.ifc.export` before routing a production
task. Existing production declarations include `cad.bim.ifc.export`, `cad.drawing.generate`,
`cad.schedule.generate`, `cad.quantity.takeoff`, `cad.scene.build`, `cad.presentation.render`,
`cad.walkthrough.package` and `cad.deliverables.package`. Require a live bound authorized provider
and a receipt for each; if missing, report the exact operation/provider gap, not a fabricated result.
IfcOpenShell/Bonsai, QGIS/GDAL, OR-Tools, IfcClash/IfcTester and OpenStudio/EnergyPlus are candidate
external adapters, not SDK-advertised operations by default. Evaluate and integrate them through
existing runtime lanes only after discovering current machinery; record unsupported capabilities.

Any analysis is preliminary without verified site and professionally supplied loads, geotechnical,
MEP and other engineering inputs. A passing schema, IDS check, energy model or collision check is
not a building-code determination. Do not set `professionalReview.permitReady` or `sealed` to true.
Never issue drawings for construction without the corresponding external professional and authority
approvals. Label proposals, measured/declared quantities and source assumptions; do not generate
material prices or supplier quotes as facts.

## Revision and deliverable acceptance

For every changed revision distinguish planned, generated, validated, approved, stale, failed and
blocked using the existing output graph. Associate each output with its generating revision,
source hash, URI, artifact SHA-256, executor version and operation receipt. Reopen the actual
output and independently validate its required geometry/semantics. Invalidate dependent energy,
drawings, quantities and presentation outputs when the upstream model changes. Track issues and
review decisions against the affected source revision; never silently promote a concept to
construction-ready.
