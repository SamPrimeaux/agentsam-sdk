import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=path=>readFileSync(new URL(path,import.meta.url),'utf8');

test('Theme Store Add uses a native authenticated install route, not the embedded Online Store',()=>{
  const sites=source('../../frontend/src/components/store/ThemeStoreInstallEntry.tsx');
  const store=source('../../frontend/src/routes/(apps)/admin/store.tsx');
  assert.match(sites,/themeStoreTrySelection/);
  assert.match(sites,/useCurrentUserState/);
  assert.match(sites,/RedirectToSignIn/);
  assert.match(sites,/startedAttempt\.current === attempt/);
  assert.match(sites,/fetch\('\/api\/admin\/website-themes\//);
  assert.match(sites,/result\.scope !== 'account'/);
  assert.match(sites,/navigateApp\(destination\.pathname \+ destination\.search\)/);
  assert.doesNotMatch(sites,/window\.location\.replace/);
  assert.doesNotMatch(sites,/<iframe|EcommerceAppView|indexedDB|localStorage/);
  assert.match(store,/<ThemeStoreInstallEntry selection=\{selected\} \/>/);
  assert.doesNotMatch(store,/if \(search\.theme_sku \|\| search\.action/);
});

test('Server validates checksum-addressed release and owns installation without a browser preview',()=>{
  const installer=source('./studio-website-theme-install.js');
  assert.match(installer,/getWebsiteThemeInstallIndex/);
  assert.match(installer,/getVerifiedInstallProject/);
  assert.match(installer,/crypto\.subtle\.digest\('SHA-256'/);
  assert.match(installer,/requireCmsSiteAccess/);
  assert.match(installer,/configuredCmsWorkers/);
  assert.match(installer,/installThemeDraft/);
  assert.match(installer,/\/admin\/sites\//);
});
