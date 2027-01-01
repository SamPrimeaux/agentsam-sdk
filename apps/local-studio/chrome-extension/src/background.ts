import {chromeApi} from './chrome-api.js';
// Open the companion from the toolbar while preserving popup handoff as a separate page.
chromeApi.runtime.onInstalled.addListener(() => {
  void chromeApi.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(() => undefined);
});
