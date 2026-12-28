/**
 * Local Studio's navigation data for the original Ecommerce Console renderer.
 * The approved product shell.js and console.css remain entirely unmodified.
 */
(function () {
  if (typeof NAV === "undefined" || typeof renderSideNav !== "function") return;

  // Platform destinations remain top-level. Installed commerce capabilities
  // reuse the original Console hierarchy rather than becoming a flat site list.
  const desktopHost = window.parent !== window ? window.parent?.agentsamConsoleHost : null;
  const desktop = Boolean(window.__AGENTSAM_DESKTOP__ || desktopHost);
  if (desktopHost) {
    window.__AGENTSAM_DESKTOP__ = true;
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      const request = new Request(input, init);
      const url = new URL(request.url, window.location.href);
      const hostedApi = url.origin === window.location.origin &&
        url.pathname.startsWith('/api/');
      if (!hostedApi) return originalFetch(input, init);
      return desktopHost.request(request);
    };
  }
  // The top-level native workbench hydrates from its existing shared identity
  // store; do not race it with a cookie fetch against the static Tauri origin.
  if (desktop && !desktopHost && typeof loadShellUser === 'function') {
    loadShellUser = async function () { return window.__shellUser || null; };
  }
  // Ecommerce website packages are discovered inside Online Store using the
  // Theme Store's release catalog. /themes is reserved for Studio appearance.
  window.__AGENTSAM_WEBSITE_THEMES_ENDPOINT = "/api/admin/website-themes";
  // This host consumes the curated navigation projection, not the route catalog.
  const main = [], channels = [], apps = [];
  // Growth is an installed product view. Its platform appearance is an
  // additive token override, not an edit to the customer's themed CSS.
  if (window.location?.pathname === "/admin/growth" &&
      !document.querySelector('link[data-agentsam-growth-host]')) {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/console-growth-host.css";
    stylesheet.dataset.agentsamGrowthHost = "true";
    document.head.appendChild(stylesheet);
  }
  NAV.main.splice(0, NAV.main.length, ...main);
  NAV.channels.splice(0, NAV.channels.length, ...channels);
  NAV.apps.splice(0, NAV.apps.length, ...apps);
  // Installed apps are projected from the host manifest, never assumed from a menu fixture.
  NAV.apps.splice(0, NAV.apps.length);
  async function refreshPlatformNavigation() {
    try {
      let response = await window.fetch('/api/studio/navigation', { credentials: 'same-origin' });
      if (!response.ok) response = await window.fetch('/admin/data/navigation.json', { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Application navigation unavailable');
      const data = await response.json();
      if (data.schema !== 'agentsam.host-navigation.v1' || !Array.isArray(data.apps)) throw new Error('Invalid application navigation');
      const inHostedAppFrame = Boolean(window.parent && window.parent !== window && !desktopHost && !hostedParent());
      NAV.main.splice(0, NAV.main.length, ...(data.primary || []).map(item =>
        inHostedAppFrame && item.id === 'home'
          ? { ...item, href: '/admin/home?__agentsamEmbedded=1' }
          : item));
      NAV.channels.splice(0, NAV.channels.length, ...(data.channels || []));
      NAV.utilities = data.utilities || [];
      NAV.apps.splice(0, NAV.apps.length, ...data.apps.map(app => ({id:app.id,href:app.href,label:app.label,icon:app.icon,aliases:app.aliases || []})));
      updateSharedNavigation();
    } catch (error) { console.error('[navigation/apps]', error); }
  }
  if (typeof window.fetch === 'function') {
    void refreshPlatformNavigation();
    window.addEventListener('agentsam:navigation-changed', refreshPlatformNavigation);
  }
  const originalSideNav = renderSideNav;
  renderSideNav = function (active, userNav, options) {
    return originalSideNav(active, userNav, options)
      .replace('<strong>Fuel &amp; Free Time</strong>', '<strong data-profile-name>Account</strong>')
      .replace('href="/admin/account"', 'href="/admin/settings/general"')
      .replace('href="/admin/preferences" class="console-menu-item"', 'href="/admin/settings/integrations" class="console-menu-item"')
      .replace('Store preferences</a>', 'Integrations</a>')
      .replace('Account &amp; password</a>', 'Account settings</a>')
      .replace('<button class="admin-logout-btn" type="button">Log out</button>', '<a href="/admin/settings/general" class="admin-logout-btn">Account settings</a>')
      .replaceAll("https://imagedelivery.net/g7wf09fCONpnidkRnR_5vw/ad23b2d9-e2e4-4ad6-eb81-9e4c983df000/thumbnail", "/brand/agentsam-gorilla/v1/pet/animated/ledge-idle.gif");
  };
  // The hosted Ecommerce Console and React Local Studio must read the same
  // user-selected shell colorway. Do not mutate the customer Console package.
  // This adapter runs after shell.js and before renderShell on packaged pages.
  function preferredDashboardAppearance() {
    try {
      const value = JSON.parse(localStorage.getItem("agentsam-shell-appearance-v1") || "null");
      if (!value || !["light", "dark", "system"].includes(value.theme)) return null;
      const mode = value.theme === "system"
        ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
        : value.theme;
      const accent = /^#[0-9a-f]{6}$/i.test(value.accent || "") ? value.accent : null;
      return { mode, accent };
    } catch { return null; }
  }
  // Some embedded hosts intentionally mock only the navigation primitives.
  // In those hosts do not create a second theme engine or assume shell.js APIs.
  if (typeof readConsoleAppearance === "function" &&
      typeof applyConsoleAppearance === "function") {
    const originalReadAppearance = readConsoleAppearance;
    const originalApplyAppearance = applyConsoleAppearance;
    readConsoleAppearance = function () {
      return preferredDashboardAppearance()?.mode || originalReadAppearance();
    };
    applyConsoleAppearance = function (value) {
      const preferred = preferredDashboardAppearance();
      const mode = originalApplyAppearance(preferred?.mode || value);
      const root = document.documentElement;
      // Reapplying a mode must also clear previous custom accent overrides.
      for (const key of ["--c-accent", "--c-accent-ink", "--c-focus"]) root.style.removeProperty(key);
      if (preferred?.accent) {
        root.style.setProperty("--c-accent", preferred.accent);
        root.style.setProperty("--c-accent-ink", "#ffffff");
        root.style.setProperty("--c-focus", preferred.accent);
      }
      return mode;
    };
    window.addEventListener("agentsam:shell-appearance", () =>
      applyConsoleAppearance(readConsoleAppearance()));
    window.addEventListener("storage", (event) => {
      if (event.key === "agentsam-shell-appearance-v1")
        applyConsoleAppearance(readConsoleAppearance());
    });
  }
  // Host composition only: the same published Nav components used by Studio.
  let sharedNavigation = null;
  let sharedNavReady = null;
  let appearanceModule = null;
  let sharedAppearance = null;
  let appearanceAccount = null;
  let appearanceRevision = 0;
  let accountTheme = null;
  let navigationMountRevision = 0;
  function acceptShellAppearance(appearance, { persist = false, accountId = null } = {}) {
    if (!appearance?.tokens || !['light','dark'].includes(appearance.theme)) return;
    sharedAppearance = appearance;
    appearanceModule?.applyStudioShellAppearance(appearance, document.documentElement);
    if (persist && accountId && appearanceModule?.writeStudioAppearanceCache) {
      appearanceModule.writeStudioAppearanceCache(accountId, appearance);
    }
    sharedNavigation?.update(appearance);
  }
  async function refreshAccountAppearance(user) {
    // React routes own their existing theme request; static Console routes use
    // the same projection and authenticated endpoint through this host adapter.
    if (!appearanceModule || document.getElementById('agentsam-host-workspace')) return;
    const account = (user || window.__shellUser)?.id || null;
    if (appearanceAccount === account) return;
    appearanceAccount = account;
    accountTheme = null;
    const revision = ++appearanceRevision;
    // Cache paints first. Legacy agentsam-shell-appearance-v1 is fallback only
    // when no Theme Studio cache/registry result exists.
    const cached = appearanceModule.readStudioAppearanceCache?.(account || undefined) || null;
    const preference = preferredDashboardAppearance();
    const fallback = {
      theme: cached?.theme || preference?.mode || document.documentElement.dataset.theme,
      accentColor: cached?.accentColor || preference?.accent,
    };
    if (cached) acceptShellAppearance(cached);
    else acceptShellAppearance(appearanceModule.projectStudioShellAppearance(null, fallback));
    if (!account) return;
    try {
      const response = await fetch('/api/studio/themes', {credentials:'same-origin'});
      if (!response.ok) throw new Error('Theme registry unavailable');
      const data = await response.json();
      if (revision !== appearanceRevision) return;
      const active = data.themes?.find(theme => String(theme.id) === String(data.activeThemeId));
      accountTheme = active || null;
      acceptShellAppearance(
        appearanceModule.projectStudioShellAppearance(active, fallback),
        { persist: true, accountId: account },
      );
    } catch (error) {
      console.warn('[navigation/theme]', error);
      // Keep last-known-good cache; do not wipe appearanceAccount so retries can skip paint flash.
      if (!cached) appearanceAccount = null;
    }
  }
  let sharedNavPath = (window.location?.pathname || '/admin/home') + (window.location?.search || '');
  const originalHydrateNav = typeof hydrateShellNav === 'function' ? hydrateShellNav : null;
  // Static product pages read the existing Studio conversation persistence only.
  // Writes remain with Studio's Work store; the React host supplies its live callbacks.
  let registeredProjects = [], projectHistoryStatus = 'loading';
  let merchantStores = [];
  let merchantStoreId = null;
  function switchMerchantStore(id) {
    if (!merchantStores.some(site => site.id === id)) return;
    merchantStoreId = id;
    try { sessionStorage.setItem('agentsam.cms.selected-site.v1', id); } catch {}
    try { localStorage.setItem('agentsam.cms.selected-site.v1', id); } catch {}
    window.dispatchEvent(new CustomEvent('agentsam:cms-site-changed', {detail:{site_id:id}}));
    navigateHost('/admin/store?site_id=' + encodeURIComponent(id));
    updateSharedNavigation();
  }
  async function refreshMerchantStores() {
    try {
      const response = await fetch('/api/cms/sites', {credentials:'same-origin'});
      if (!response.ok) return;
      const data = await response.json();
      merchantStores = Array.isArray(data.sites) ? data.sites : [];
      let cached = null;
      try { cached = sessionStorage.getItem('agentsam.cms.selected-site.v1'); } catch {}
      const requested = new URLSearchParams(location.search).get('site_id');
      const eligible = id => id && merchantStores.some(site => site.id === id);
      merchantStoreId = [requested, cached, data.default_site_id, merchantStores[0]?.id].find(eligible) || null;
      updateSharedNavigation();
    } catch { /* Account-scoped sites may not be available outside hosted CMS. */ }
  }
  function openCreateMerchantStore() {
    // Use the same public -> auth -> account-owned merchant setup for every user.
    // A document navigation is required: /start is not an SPA dashboard route.
    const parent = hostedParent();
    (parent || window).location.assign('/start');
  }

  async function refreshWorkspaceProjects() {
    projectHistoryStatus='loading';updateSharedNavigation();
    try {
      const response=await fetch('/api/work/snapshot?surface=projects',{credentials:'same-origin'});
      if(!response.ok)throw new Error('Project registry unavailable');
      const payload=await response.json();
      if(!Array.isArray(payload.snapshot?.projects))throw new Error('Project registry unavailable');
      registeredProjects=payload.snapshot.projects;projectHistoryStatus='ready';
    } catch {projectHistoryStatus='error';}
    updateSharedNavigation();
  }
  function updateStoredChat(id, transform) {
    try {
      const saved = JSON.parse(window.localStorage.getItem('agentsam-work-v1') || 'null');
      if (!saved?.state) return false;
      const existing = Array.isArray(saved.state.chats) ? saved.state.chats : saved.state.trails;
      if (!Array.isArray(existing)) return false;
      let found = false;
      saved.state.chats = existing.map(chat => {
        if (chat.id !== id) return chat;
        found = true;
        return transform(chat);
      });
      if (!found) return false;
      delete saved.state.trails;
      window.localStorage.setItem('agentsam-work-v1', JSON.stringify(saved));
      window.dispatchEvent(new CustomEvent('agentsam:workspace-navigation'));
      return true;
    } catch { return false; }
  }
  async function patchRegisteredProject(id, patch, failureMessage) {
    try {
      const response = await fetch('/api/projects/' + encodeURIComponent(id), {
        method: 'PATCH', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch)
      });
      if (!response.ok) throw new Error('Project update failed (' + response.status + ')');
      await refreshWorkspaceProjects();
      return true;
    } catch (error) {
      console.error('[workspace-navigation] project update failed', error);
      window.alert(failureMessage);
      return false;
    }
  }
  function workspaceNavigation() {
    const live = window.__agentsamWorkspaceNavigation || hostedParent()?.__agentsamWorkspaceNavigation;
    if (live) return live;
    let chats=[];
    try {const saved=JSON.parse(localStorage.getItem('agentsam-work-v1') || 'null');chats=Array.isArray(saved?.state?.chats)?saved.state.chats:Array.isArray(saved?.state?.trails)?saved.state.trails:[];}catch{/* Unavailable persistence has an honest empty state. */}
    return {
      projects:registeredProjects.map(item=>{const updatedAt=Date.parse(item.updatedAt || '');return {id:item.id,name:item.name,pinned:item.starred,updatedAt:Number.isFinite(updatedAt)?updatedAt:undefined};}),
      conversations:chats.filter(item=>item.id!=='chat-studio'||item.messages?.some(message=>message.role==='user')).map(item=>({id:item.id,title:item.title,projectId:item.workProjectId,pinned:item.pinned,updatedAt:item.updatedAt})),
      historyStatus:projectHistoryStatus,onRetryHistory:refreshWorkspaceProjects,
      onSelectConversation:id=>navigateHost('/admin/chats/'+encodeURIComponent(id)),
      onSelectProject:id=>navigateHost('/admin/projects/'+encodeURIComponent(id)),
      onPinConversation:id=>{
        if (!updateStoredChat(id, chat=>({...chat,pinned:!chat.pinned}))) window.alert('Conversation pin could not be saved. Please retry.');
      },
      onRenameConversation:(id,title)=>{
        const normalized=String(title || '').trim();
        if (!normalized) return;
        if (!updateStoredChat(id, chat=>({...chat,title:normalized,updatedAt:Date.now()}))) window.alert('Conversation name could not be saved. Please retry.');
      },
      onPinProject:id=>{
        const selected=registeredProjects.find(item=>item.id===id);
        if (selected) void patchRegisteredProject(id,{starred:!selected.starred},'Project pin could not be saved. Please retry.');
      },
      onRenameProject:(id,name)=>{
        const normalized=String(name || '').trim();
        if (normalized) void patchRegisteredProject(id,{name:normalized},'Project name could not be saved. Please retry.');
      },
    };
  }
  let accountAvatarPreference = null;
  let avatarAccountId = null;
  let avatarRequest = null;
  function resolvedProfileAvatar(profile) {
    const pref = avatarAccountId === profile?.id ? accountAvatarPreference : null;
    if (pref?.mode === 'initials') return null;
    if (pref?.mode === 'companion') return safeAvatarUrl(pref.companion_url) || (pref.follows_active ? safeAvatarUrl(pref.avatar_url) : null);
    return safeAvatarUrl(pref?.avatar_url || profile?.avatar_url) ||
      (pref?.mode !== 'photo' ? safeAvatarUrl(pref?.companion_url) : null) || null;
  }
  async function refreshProfileAvatar(user = window.__shellUser, force = false) {
    const id = user?.id || null;
    if (!force && id === avatarAccountId) return;
    avatarRequest?.abort();
    if (id !== avatarAccountId) accountAvatarPreference = null;
    avatarAccountId = id;
    if (!id) return;
    const controller = avatarRequest = new AbortController();
    try {
      const res = await fetch('/api/settings/account-avatar', { credentials:'same-origin', signal:controller.signal });
      if (!res.ok) return;
      const data = await res.json();
      if (controller.signal.aborted || avatarAccountId !== id) return;
      accountAvatarPreference = data;
      updateSharedNavigation(window.__shellUser || user);
    } catch (error) { if (!controller.signal.aborted) console.warn('[profile appearance]', error); }
  }
  async function selectProfileAvatarMode(mode) {
    const id = window.__shellUser?.id;
    if (!id) return;
    const res = await fetch('/api/settings/account-avatar', { method:'PUT', credentials:'same-origin',
      headers:{'content-type':'application/json'}, body:JSON.stringify({mode}) });
    if (!res.ok) throw new Error('Profile appearance could not be saved');
    const data = await res.json();
    if (window.__shellUser?.id !== id) return;
    avatarRequest?.abort();
    avatarAccountId = id;
    accountAvatarPreference = data;
    updateSharedNavigation();
    window.dispatchEvent(new Event('agentsam:account-avatar-changed'));
  }
  for (const eventName of ['agentsam:companions-changed','agentsam:account-avatar-changed','agentsam:account-profile-changed']) {
    window.addEventListener(eventName, () => void refreshProfileAvatar(window.__shellUser, true));
  }
  window.addEventListener('focus', () => void refreshProfileAvatar(window.__shellUser, true));
  function navigationValue(user) {
    const profile = user || window.__shellUser || {};
    const sitesForMenu = typeof merchantStores !== 'undefined' ? merchantStores : [];
    const toDestination = (item, index) => ({
      id: item.id || item.href || String(index), label: item.label, href: item.href, exact: item.exact === true,
      icon: item.icon ? window.AgentSamNav?.navIcon?.(({agentic:'agentsam',email:'mail',messageSquare:'agentsam',box:'cad',layers:'apps',film:'moviemode',globe:'browser'})[item.icon] || item.icon) : undefined,
      children: item.children?.map(toDestination),
      ...(item.id === 'installed-apps' ? {
        action: {label:'Install apps', onSelect:()=>window.AgentSamNav?.openAppsInstaller?.()},
        onSelect: ()=>window.AgentSamNav?.openAppsInstaller?.(),
      } : {})
    });
    const nav = buildUserNav(profile);
    const currentPath = sharedNavPath.split('?')[0];
    const activeApp = nav.apps.find(app => [app.href, ...(app.aliases || [])].some(route =>
      route && (route.includes('?')
        ? sharedNavPath === route
        : currentPath === route || currentPath.startsWith(route + '/'))));
    const appIcon = activeApp && activeApp.id !== 'local-studio'
      ? window.AgentSamNav?.navIcon?.(({messageSquare:'agentsam',box:'cad',film:'moviemode',layers:'apps'})[activeApp.icon] || activeApp.icon)
      : undefined;
    return {
      pathname: sharedNavPath.startsWith('/admin/products/help/artwork') ? '/admin/settings/docs?topic=artwork' : sharedNavPath, showHistory: true, showSidebarHeader: false,
      ...workspaceNavigation(),
      productSwitcher: {
        active: 'agentsam',
        options: workspaceNavigation().productSwitcher?.options || [
          {id:'agentsam',label:'AgentSam',description:'Chat, plan, and work',logo:'/brand/agentsam-mark-on-dark.svg',lightLogo:'/brand/agentsam-mark-on-light.svg'},
          {id:'code',label:'Code',description:'Build, debug, and ship',logo:'/brand/agentsam-code.svg'}
        ],
        onSelect: id => {
          if (id !== 'agentsam' && id !== 'code') return;
          const live = workspaceNavigation().productSwitcher;
          if (live) live.onSelect(id);
          else navigateHost('/admin/agentsam?application=' + id);
        },
      },
      ...(sharedNavPath.startsWith('/admin/settings') ? {breadcrumbs:[{id:'settings',label:'Settings',href:'/admin/settings/general'}]} : {}),
      ...(sharedNavPath.startsWith('/admin/products/help/artwork') || sharedNavPath.startsWith('/admin/settings/docs') ? {breadcrumbs:[{id:'settings',label:'Settings',href:'/admin/settings/general'},{id:'docs',label:'Documentation',href:'/admin/settings/docs'},...(sharedNavPath.includes('artwork')?[{id:'artwork-guide',label:'Artwork Help'}]:[])]} : {}),
      brand: { name: activeApp?.label || 'AgentSam', icon: appIcon,
        logo: '/brand/agentsam-mark-on-dark.svg',
        lightLogo: '/brand/agentsam-mark-on-light.svg', home: '/admin/home' },
      destinations: [...(workspaceNavigation().codeDestination ? [workspaceNavigation().codeDestination] : []), ...[...nav.main.filter(entry => entry.id !== 'projects'), { id: 'sales-channels', label: 'Sales channels', icon: 'store', children: nav.channels },
        { id: 'installed-apps', label: 'Apps', icon: 'apps', children: nav.apps }, ...(nav.utilities || [])].map(toDestination)],
      account: { id: profile.id || 'local', name: profile.id ? profile.display_name || profile.email || 'Account' : 'Local account',
        avatar: resolvedProfileAvatar(profile) || undefined, avatarKind: accountAvatarPreference?.mode === "companion" ? "companion" : undefined, plan: profile.id ? profile.email || 'Personal workspace' : 'Sign in required' },
      accountActions: [
        { id:'stores',label:'Stores',icon:window.AgentSamNav?.navIcon?.('store'),children:[
          ...sitesForMenu.map(site => ({id:'store-' + site.id,
            label:(site.name || site.slug || 'Store') + (site.id === merchantStoreId ? ' · Current' : ''),
            onSelect:() => switchMerchantStore(site.id)})),
          {id:'store-create',label:'Create store',separatorBefore:sitesForMenu.length > 0,onSelect:() => openCreateMerchantStore()}
        ]},
        { id:'account',label:'Account',icon:window.AgentSamNav?.navIcon?.('user'),onSelect:() => navigateHost('/admin/settings/general') },
        ...(profile.id && accountAvatarPreference?.follows_active ? [{id:'profile-appearance',label:'Profile appearance',onSelect:() => navigateHost('/admin/settings/general?view=account')}] :
          profile.id ? [{id:'profile-appearance',label:'Profile appearance',children:[
          ['auto','Profile image or active companion'],['photo','My profile image'],['companion','Active companion'],['initials','My initials']
        ].map(([mode,label])=>({id:'avatar-'+mode,label,icon:(accountAvatarPreference?.mode || 'auto')===mode ? window.AgentSamNav?.navIcon?.('check') : undefined,onSelect:()=>void selectProfileAvatarMode(mode).catch(()=>window.alert('Profile appearance could not be saved. Please try again.'))}))}] : []),
        { id:'settings',label:'Settings',onSelect:() => navigateHost('/admin/settings/general') },
        ...(!profile.id ? [{id:'sign-in',label:'Sign in',onSelect:() => navigateHost('/auth/login')}] : profile.can_sign_out === false ? [] : [{
          id:'sign-out',label:'Sign out',separatorBefore:true,onSelect:async () => {
            if (window.__agentsamSignOut) { await window.__agentsamSignOut(); return; }
            const response=await fetch('/api/admin/logout',{method:'POST',credentials:'same-origin'});
            if(response.ok) window.location.assign('/auth/login');
            else window.alert('Sign out could not be completed. Please try again.');
          }
        }])
      ],
      // Search is discoverable in the authorized side navigation. Reuse the
      // existing Console search dialog, never create a second search engine.
      onSearch: () => document.getElementById('console-search-trigger')?.click(),
      onNavigate: navigateHost
    };
  }
  function hostedParent() {
    try {
      const parent = window.parent;
      return !desktop && parent && parent !== window && parent.location?.origin === window.location?.origin ? parent : null;
    } catch { return null; }
  }
  function navigateParentShell(href) {
    if (!href || !href.startsWith('/') || href.startsWith('//')) return false;
    const parent = hostedParent();
    if (!parent) return false;
    // Stay inside the authenticated React shell. Full document assigns to
    // /admin/content (and similar) previously remounted the packaged console
    // without the SPA session boundary and bounced signed-in users to login.
    try {
      parent.dispatchEvent(new CustomEvent('agentsam:navigate', { detail: { to: href } }));
      return true;
    } catch {
      return false;
    }
  }
  function navigateHost(href) {
    if (navigateParentShell(href)) return;
    if (desktopHost) desktopHost.navigate(href);
    else if (desktop) window.location.hash = '#' + href;
    else if (document.querySelector('#agentsam-host-workspace .agentsam-shell')) window.dispatchEvent(new CustomEvent('agentsam:navigate', {detail:{to:href}}));
    else {
      const link = document.createElement('a'); link.href = href;
      document.body.appendChild(link); link.click(); link.remove();
    }
  }
  // Embedded product documents share host history through the SPA navigator.
  document.addEventListener('click', event => {
    const parent = hostedParent();
    if (!parent || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.button != null && event.button !== 0)) return;
    const link = event.target?.closest?.('a[href]');
    if (!link || (link.getAttribute('target') && link.getAttribute('target') !== '_self') || link.hasAttribute?.('download')) return;
    const href = link.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    navigateParentShell(href);
  }, true);
  // Static Ecommerce page controllers also navigate programmatically when
  // switching pages or selecting a template. Forward those transitions through
  // the same installed-app router used by actual anchor clicks.
  window.__agentsamAdminNavigate = function (href) {
    if (typeof href !== 'string' || !href.startsWith('/admin/') || href.startsWith('//')) return false;
    if (desktopHost || hostedParent()) { navigateHost(href); return true; }
    return false;
  };
  function loadSharedNavigation() {
    if (sharedNavReady) return sharedNavReady;
    sharedNavReady = new Promise((resolve, reject) => {
      if (!document.getElementById('agentsam-shared-nav-css')) {
        const css = document.createElement('link'); css.id = 'agentsam-shared-nav-css';
        css.rel = 'stylesheet'; css.href = '/admin/css/agentsam-nav.css'; document.head.appendChild(css);
        const hostCss = document.createElement('link'); hostCss.rel = 'stylesheet';
        hostCss.href = '/admin/css/shared-nav-host.css'; document.head.appendChild(hostCss);
      }
      if (window.AgentSamNav) { resolve(); return; }
      const script = document.createElement('script'); script.src = '/admin/js/agentsam-nav.js';
      script.onload = () => resolve(); script.onerror = () => reject(new Error('Navigation could not load'));
      document.head.appendChild(script);
    });
    return sharedNavReady;
  }
  async function mountSharedNavigation() {
    const revision = ++navigationMountRevision;
    await loadSharedNavigation();
    if (revision !== navigationMountRevision) return;
    const aside = document.querySelector('.console-sidenav.admin-sidebar');
    if (!aside || document.body.dataset.shellMode === 'theme-editor') return;
    appearanceModule = await import('/admin/js/shell-appearance.mjs');
    if (revision !== navigationMountRevision || !aside.isConnected) return;
    sharedNavigation?.unmount();
    aside.replaceChildren(); aside.classList.remove('is-collapsed');
    // The fallback rail starts inert on mobile. Restore interaction authority
    // before the shared nav mounts its own independently managed drawer.
    aside.inert = false;
    const workspace = document.querySelector('.console-workspace');
    if (workspace) workspace.inert = false;
    document.body.classList.add('agentsam-shared-navigation', 'admin-dock-off');
    const leading = document.querySelector('.console-topbar-spacer');
    if (leading) {
      leading.removeAttribute('aria-hidden');
      leading.innerHTML = '<button type="button" class="console-icon-btn" data-shared-nav-toggle aria-label="Open navigation" title="Open navigation" aria-controls="agentsam-global-navigation" aria-expanded="false"><span class="as-host-nav-morph" aria-hidden="true"><i></i><i></i><i></i></span></button>';
    }
    aside.id = 'agentsam-global-navigation';
    sharedNavigation = window.AgentSamNav.mountNav({
      sidenav: aside, value: navigationValue(), defaultOpen: !window.matchMedia("(max-width: 901px)").matches, peekable: false, resizable: true, mobileBreakpoint: 901,
      stateStore: window.__agentsamNavigationStore,
      onStateChange: ({open}) => {
        const toggle = leading?.querySelector('[data-shared-nav-toggle]');
        if (!toggle) return;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
        toggle.setAttribute('title', open ? 'Close navigation' : 'Open navigation');
      },
      storageKey: 'agentsam-nav:v2:' + (window.__shellUser?.id || 'local'),
      ...(sharedAppearance || appearanceModule.projectStudioShellAppearance(null, {theme:document.documentElement.dataset.theme || readConsoleAppearance(), accentColor:preferredDashboardAppearance()?.accent}))
    });
    window.__agentsamNavigationStore = sharedNavigation.stateStore;
    aside.removeAttribute('data-shared-nav-pending');
    window.dispatchEvent(new Event('agentsam:navigation-ready'));
    updateSharedNavigation();
    void refreshMerchantStores();
    if (!window.__agentsamWorkspaceNavigation) void refreshWorkspaceProjects();
  }
  function updateSharedNavigation(user) {
    sharedNavigation?.update({ value: navigationValue(user), ...(sharedAppearance || {theme:document.documentElement.dataset.theme || readConsoleAppearance()}), storageKey: 'agentsam-nav:v2:' + ((user || window.__shellUser)?.id || 'local') });
    void refreshAccountAppearance(user);
    void refreshProfileAvatar(user || window.__shellUser);
  }
  if (typeof renderShell === 'function') {
    const originalRender = renderShell;
    renderShell = function (active, html, options) {
      sharedNavigation?.unmount(); sharedNavigation = null;
      sharedNavPath = (active || window.location.pathname) + (active?.includes('?') ? '' : window.location.search);
      const result = originalRender(active, html, { ...options, hostOwnsAgentControls: true });
      // Ecommerce shell.js still paints a legacy rail synchronously. Drop it at once so
      // agentsam-nav (owner of navigation presentation) is never preceded by a second nav.
      const legacyRail = document.querySelector('.console-sidenav.admin-sidebar');
      if (legacyRail && document.body.dataset.shellMode !== 'theme-editor') {
        legacyRail.replaceChildren();
        legacyRail.setAttribute('data-shared-nav-pending', 'true');
      }
      mountSharedNavigation().catch(error => {
        console.error('[navigation]', error);
        // Shared navigation unavailable: restore the packaged rail rather than leave no navigation.
        document.querySelector('.console-sidenav.admin-sidebar')?.removeAttribute('data-shared-nav-pending');
        if (!sharedNavigation && originalHydrateNav) originalHydrateNav(window.__shellUser, active);
      });
      return result;
    };
  }
  if (originalHydrateNav) hydrateShellNav = function (user, active) {
    sharedNavPath = active ? active + (active.includes('?') ? '' : (window.location?.search || '')) : sharedNavPath;
    if (!sharedNavigation) originalHydrateNav(user, active);
    else hydrateShellProfile(user);
    updateSharedNavigation(user);
  };
  window.addEventListener?.('agentsam:navigation', event => {
    sharedNavPath = event.detail?.pathname || window.location.pathname;
    updateSharedNavigation();
  });
  function refreshAppearancePreference() {
    if (appearanceModule && !document.getElementById('agentsam-host-workspace')) {
      const preference = preferredDashboardAppearance();
      acceptShellAppearance(appearanceModule.projectStudioShellAppearance(accountTheme, {theme:preference?.mode || document.documentElement.dataset.theme, accentColor:preference?.accent}));
    }
    updateSharedNavigation();
  }
  window.addEventListener?.('agentsam:shell-appearance', refreshAppearancePreference);
  window.addEventListener?.('storage', event => { if (event.key === 'agentsam-shell-appearance-v1') refreshAppearancePreference(); });
  window.addEventListener?.('agentsam:workspace-navigation', () => updateSharedNavigation());
  window.addEventListener?.('agentsam:theme-applied', event => acceptShellAppearance(event.detail));
  if (typeof MutationObserver !== 'undefined') new MutationObserver(() => updateSharedNavigation()).observe(document.documentElement, {attributes:true,attributeFilter:['data-theme']});
  if (typeof document !== 'undefined') document.addEventListener('click', event => {
    if (!sharedNavigation) return;
    const toggle = event.target?.closest?.('[data-shared-nav-toggle], [data-console-nav-toggle], #admin-menu-toggle');
    if (toggle) {
      event.preventDefault(); event.stopImmediatePropagation(); sharedNavigation.toggle();
      return;
    }
    // Mobile reveal navigation keeps a visible portion of the page at the right.
    // Tapping that foreground closes the menu without activating page controls.
    if (window.matchMedia('(max-width: 900px)').matches &&
        document.querySelector('.as-nav-mobile-push-shell[data-open="true"]') &&
        event.target?.closest?.('.console-workspace, .console-topbar')) {
      event.preventDefault(); event.stopImmediatePropagation();
      sharedNavigation.setOpen(false);
    }
  }, true);
  const originalProfile = typeof hydrateShellProfile === 'function' ? hydrateShellProfile : null;
  if (originalProfile) hydrateShellProfile = function (user) {
    user = window.__shellUser || user;
    updateSharedNavigation(user);
    originalProfile(user && { ...user, avatar_url: resolvedProfileAvatar(user) });
    document.querySelectorAll('.console-profile-store-logo').forEach(image => {
      image.src = user?.avatar_url && safeAvatarUrl(user.avatar_url) || '/brand/agentsam-gorilla/v1/pet/ledge/ledge-idle.svg';
    });
  };
  if (desktop && !window.__agentsamConsoleLinks) {
    window.__agentsamConsoleLinks = true;
    document.addEventListener("click", function (event) {
      const link = event.target?.closest?.("a[href]");
      if (event.defaultPrevented || !link || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (link.getAttribute('target') === '_blank' || link.hasAttribute?.('download')) return;
      const path = link.getAttribute("href");
      if (!path || !path.startsWith("/") || path.startsWith("//")) return;
      event.preventDefault();
      // First-party dashboard tools stay on their canonical Studio routes.
      // Ecommerce-owned editor documents (/admin/products, orders, etc.) stay
      // inside the installed Ecommerce app, not the Studio route tree.
      const studioAdminMounts = [
        "/admin/home", "/admin/agentsam", "/admin/chats", "/admin/analytics",
        "/admin/build", "/admin/operations", "/admin/pages", "/admin/preferences",
        "/admin/artifacts", "/admin/browse", "/admin/cad", "/admin/campaigns",
        "/admin/canvas", "/admin/cli", "/admin/cms", "/admin/collaborate",
        "/admin/content", "/admin/database", "/admin/docs", "/admin/files",
        "/admin/forms", "/admin/goalguru", "/admin/help/cms", "/admin/ideas",
        "/admin/library", "/admin/mail", "/admin/media", "/admin/moviemode",
        "/admin/onboarding-preview", "/admin/projects", "/admin/samsketch",
        "/admin/settings", "/admin/store",
        "/admin/themes", "/admin/tickets", "/admin/widgets",
        "/admin/apps/ecommerce-cms-agentsam",
      ];
      // Platform and commerce analytics remain distinct canonical Studio routes.
      const isStudioAnalyticsDestination = /^\/admin\/analytics(?:\/(?:overview|finance|health|security))?\/?$/.test(path.split("?", 1)[0]);
      const isStudioBuildDestination = ["/admin/build", "/admin/operations", "/admin/pages", "/admin/preferences"].includes(path.split("?", 1)[0].replace(/\/$/, ""));
      const isStudioAdminDestination = isStudioAnalyticsDestination || isStudioBuildDestination || (!path.startsWith("/admin/analytics/") &&
        studioAdminMounts.some((mount) => path === mount || path.startsWith(mount + "/")));
      const destination = path.startsWith("/admin/") && isStudioAdminDestination ? path
        : path.startsWith("/admin/")
          ? "/admin/apps/ecommerce-cms-agentsam?page=" + encodeURIComponent(path)
          : path;
      if (desktopHost) desktopHost.navigate(destination);
      else window.location.hash = "#" + destination;
    }, true);
  }

  // The legacy Ecommerce console uses the same authenticated inbox as the React shell.
  let currentNotices=[];
  let lastUnread=0;
  async function inbox(path, method='GET') {
    const response=await window.fetch(path,{method,credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw new Error('notifications_unavailable');
    return response.json();
  }
  function updateBell(count) {
    const trigger=document.getElementById('console-notifications-trigger');
    if(!trigger)return;
    trigger.setAttribute('aria-label',count?`Notifications (${count} unread)`:'Notifications');
    trigger.dataset.unreadCount=String(count);
    const old=trigger.querySelector('[data-unread-dot]');
    if(old)old.remove();
    if(count>0){
      const dot=document.createElement('span');dot.dataset.unreadDot='true';dot.setAttribute('aria-hidden','true');
      dot.style.cssText='position:absolute;top:3px;right:3px;width:8px;height:8px;background:#f05252;border-radius:50%;pointer-events:none';
      trigger.style.position='relative';trigger.append(dot);
    }
  }
  async function loadAccountNotifications() {
    const panel=document.getElementById('console-notifications-menu');
    if(!panel)return;
    const heading=document.createElement('strong');heading.textContent='Notifications';
    const state=document.createElement('p');state.setAttribute('role','status');state.textContent='Loading notifications…';
    panel.replaceChildren(heading,state);
    try {
      const payload=await inbox('/api/notifications?limit=20');
      if(!payload.ok||!Array.isArray(payload.notifications))throw Error('invalid_inbox');
      currentNotices=payload.notifications;lastUnread=payload.unreadCount||0;
      updateBell(lastUnread);state.remove();
      if(!currentNotices.length){const empty=document.createElement('p');empty.textContent='No notifications yet.';panel.append(empty);}
      currentNotices.forEach(item=>{
        const article=document.createElement('article');article.className='studio-notification';
        const action=document.createElement('button');action.type='button';action.className='console-btn';
        action.style.cssText='display:block;width:100%;text-align:left;white-space:normal';
        action.textContent=(item.readAt?'':'● ')+item.title;
        const message=document.createElement('p');message.textContent=item.message;
        const when=document.createElement('small');when.textContent=item.channel+' · '+new Date(item.createdAt*1000).toLocaleString();
        action.addEventListener('click',async()=>{
          try{await inbox('/api/notifications/'+encodeURIComponent(item.id)+'/read','POST');await loadAccountNotifications();
            if(typeof item.destination==='string'&&item.destination.startsWith('/')&&!item.destination.startsWith('//'))window.location.assign(item.destination);
          }catch{state.textContent='Could not mark notification read.';panel.prepend(state);}
        });
        article.append(action,message,when);panel.append(article);
      });
      if(lastUnread>0){const all=document.createElement('button');all.className='console-btn';all.type='button';all.textContent='Mark all as read';
        all.addEventListener('click',async()=>{try{await inbox('/api/notifications/read-all','POST');await loadAccountNotifications();}catch{state.textContent='Could not mark all read.';panel.prepend(state);}});
        panel.append(all);}
    }catch{state.textContent='Notifications could not load.';}
    const refresh=document.createElement('button');refresh.type='button';refresh.className='console-btn';refresh.textContent='Refresh';
    refresh.addEventListener('click',()=>void loadAccountNotifications());panel.append(refresh);
  }
  document.addEventListener('click',event=>{
    if(event.target?.closest?.('#console-notifications-trigger'))void loadAccountNotifications();
  },true);
  // Keep the icon fresh even when the menu stays closed.
  {
    const refreshCount=async()=>{try{const payload=await inbox('/api/notifications?limit=1');if(payload.ok)updateBell(payload.unreadCount||0);}catch{}};
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>void refreshCount(),{once:true});
    else void refreshCount();
    if(typeof window.setInterval==='function')window.setInterval(refreshCount,30_000);
  }

})();
