/* Packaged Ecommerce CMS embed catalog + install UI.
 * Catalog entries are templates. Install creates a page-owned CMS section
 * instance (cms_page_sections + cms_section_blocks) via the admin CMS API.
 */
(async () => {
  'use strict';
  if (new URLSearchParams(location.search).has('showcase')) return;
  if (window.__agentsamCmsSourceHostReady) await window.__agentsamCmsSourceHostReady;
  if (window.__agentsamThemeEditorEntryReady) {
    const entry = await window.__agentsamThemeEditorEntryReady;
    if (!entry?.ready) return;
  }
  const drawer = document.querySelector('[data-drawer-panel="app-embeds"]');
  const inspector = document.querySelector('.theme-editor-panel');
  if (!drawer || !inspector) return;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // Canonical public discovery destination; installation itself stays inside
  // the authenticated, site-owned CMS catalog-resources transaction.
  const appStoreUrl = 'https://apps.inneranimalmedia.com/collections/embeds';
  // The installed Theme Project editor is an isolated srcdoc frame. Its
  // versioned project adapter does not implement CMS catalog-resources.
  // Never send guessed site/page writes from that draft into another CMS page.
  const projectHost = window.AgentSamThemeEditorHost || null;
  const canInstall = !projectHost || projectHost.adapter?.capabilities?.catalogResources === true;
  const glyph = icon => ({'megaphone':'◩','mail':'✉','mail-open':'▣','send':'↗'}[icon]||'⊞');
  const editableFields = ['first_name','last_name','email','phone','message'];
  const fieldLabel = value => ({
    first_name:'First name',last_name:'Last name',email:'Email address',
    phone:'Phone',message:'Message'
  })[value] || value;
  const local = new Map();
  let catalog = [], installed = [], selected = '', search = '', busy = false, catalogError = false;
  const pageSlug = () => new URLSearchParams(location.search).get('slug') || 'home';
  const pane = document.createElement('section');
  pane.className = 'te-embed-review-inspector';
  pane.hidden = true;
  pane.setAttribute('aria-label', 'Storefront embed configuration');
  inspector.append(pane);
  const dialog = document.createElement('dialog');
  dialog.className = 'te-embed-review-dialog';
  dialog.setAttribute('aria-label', 'Storefront embed interactive preview');
  document.body.append(dialog);
  const pickerDialog = document.createElement('dialog');
  pickerDialog.className = 'te-embed-picker-dialog';
  pickerDialog.setAttribute('aria-label', 'Pick a storefront app');
  document.body.append(pickerDialog);
  const marketplace = new URLSearchParams(location.search);
  const marketplaceKind = marketplace.get('marketplace_kind');
  const marketplaceKey = marketplace.get('marketplace_key');
  let pageReady = false;
  let catalogReady = false;
  let handoffOpened = false;

  function openMarketplaceHandoff() {
    if (handoffOpened || !pageReady || !catalogReady ||
        !['plugin', 'cms_embed'].includes(marketplaceKind) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(marketplaceKey || '')) return;
    handoffOpened = true;
    document.querySelector('[data-drawer-mode="app-embeds"]')?.click();
    if (marketplaceKind === 'cms_embed' && get(marketplaceKey)) {
      open(marketplaceKey);
      return;
    }
    const notice = document.createElement('p');
    notice.className = 'ter-muted';
    notice.setAttribute('role', 'status');
    if (marketplaceKind === 'plugin') {
      notice.textContent = 'This app is configured in AgentSam. Storefront embeds are available below.';
      const settings = document.createElement('a');
      settings.href = '/settings/customize?' + new URLSearchParams({view:'plugins', plugin:marketplaceKey});
      settings.textContent = 'Review app permissions';
      notice.append(' ', settings);
    } else {
      notice.textContent = 'This embed is unavailable for the current editor.';
    }
    drawer.querySelector('.ter-picker-launch')?.after(notice);
  }

  document.addEventListener('theme-editor:global-settings-ready', () => {
    pageReady = true;
    queueMicrotask(openMarketplaceHandoff);
  }, {once:true});

  const get = key => {
    const app = catalog.find(item => item.key === key);
    if (!app) return null;
    if (!local.has(key)) local.set(key, structuredClone(app.default_config || {}));
    return {app, config:local.get(key)};
  };
  const note = value => {
    const node = pane.querySelector('[data-embed-note]');
    if (node) node.textContent = value;
  };
  const close = () => {
    pane.hidden = true;
    pane.replaceChildren();
    selected = '';
    inspector.querySelector('#te-inspector-body')?.removeAttribute('aria-hidden');
    renderList();
  };
  const field = (name,label,value,type='text',extras='') =>
    '<label class="ter-field"><span>'+esc(label)+'</span><input type="'+type+'" data-embed-input="'+esc(name)+'" value="'+esc(value)+'" '+extras+'></label>';
  const checkbox = (name,label,value) =>
    '<label class="ter-check"><span>'+esc(label)+'</span><input type="checkbox" data-embed-check="'+esc(name)+'"'+(value?' checked':'')+'></label>';
  const select = (name,label,value,options) =>
    '<label class="ter-field"><span>'+esc(label)+'</span><select data-embed-select="'+esc(name)+'">'+
    options.map(option=>'<option value="'+esc(option)+'"'+(option===value?' selected':'')+'>'+esc(option.replace(/-/g,' '))+'</option>').join('')+
    '</select></label>';
  const hexValue = value => /^#[0-9a-f]{6}$/i.test(value || '') ? value : '';
  const colorField = (key,label,value) =>
    '<div class="ter-field"><span>'+esc(label)+'</span><div class="ter-color">'+
    '<input type="color" aria-label="'+esc(label+' picker')+'" data-embed-swatch="'+esc(key)+'" value="'+esc(hexValue(value)||'#000000')+'">'+
    '<input type="text" data-embed-input="'+esc(key)+'" value="'+esc(value||'')+'" placeholder="Theme color" pattern="#[a-fA-F0-9]{6}" aria-label="'+esc(label)+'">'+
    '<button type="button" data-embed-color-clear="'+esc(key)+'">Use theme</button></div></div>';
  const imageField = (key,label,value,hint) =>
    '<div class="ter-field ter-image"><span>'+esc(label)+'</span>'+
    '<div class="ter-image-drop" data-embed-drop="'+esc(key)+'" tabindex="0" role="button" aria-label="Drop or choose an image">'+
    (value ? '<img src="'+esc(value)+'" alt="">' : '<em>Drop an image here, or choose one</em>')+'</div>'+
    '<div class="ter-image-actions"><label class="ter-upload">Choose image<input type="file" accept="image/*" data-embed-file="'+esc(key)+'" hidden></label>'+
    (value ? '<button type="button" data-embed-image-clear="'+esc(key)+'">Remove</button>' : '')+'</div>'+
    '<input type="text" data-embed-input="'+esc(key)+'" value="'+esc(value||'')+'" placeholder="/media/… or https://…" aria-label="'+esc(label+' link')+'">'+
    (hint ? '<p class="ter-muted">'+esc(hint)+'</p>' : '')+'<p class="ter-muted" data-embed-image-note role="status"></p></div>';
  function chatSettings(app, config) {
    const fields = (app.editor_fields || []).filter(spec => !spec.owner_only);
    const render = spec => {
      const {key,label,type}=spec;
      const value=config[key];
      if(type==='toggle') return checkbox(key,label,value);
      if(type==='select'||type==='radio') return select(key,label,value,spec.options);
      if(type==='range') return field(key,label,value,'number','min="'+esc(spec.min)+'" max="'+esc(spec.max)+'" step="1"');
      if(type==='textarea') return '<label class="ter-field"><span>'+esc(label)+'</span><textarea rows="3" maxlength="400" data-embed-input="'+esc(key)+'">'+esc(value)+'</textarea></label>';
      if(type==='product_picker') return field(key,'Featured product IDs',Array.isArray(value)?value.join(', '):'')+
        '<p class="ter-muted">Enter up to four published product IDs from this site.</p>';
      if(type==='color') return colorField(key,label,value||'');
      if(type==='image') return imageField(key,label,value||'',spec.hint);
      return field(key,label,value||'');
    };
    const groups = new Map();
    for (const spec of fields) {
      const name = spec.group || 'Chat settings';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(spec);
    }
    return checkbox('enabled','Show online store chat',config.enabled===true)+
      [...groups.entries()].map(([name,specs],index) =>
        '<details'+(index===0?' open':'')+'><summary>'+esc(name)+'</summary>'+specs.map(render).join('')+'</details>').join('');
  }
  const installedFor = key => installed.filter(item => item.catalog_key === key);

  function withPageIdentity(path) {
    const url = new URL(path, location.origin);
    const current = new URLSearchParams(location.search);
    for (const key of ['site_id', 'page_id']) {
      const value = current.get(key);
      if (value && !url.searchParams.has(key)) url.searchParams.set(key, value);
    }
    return url.pathname + url.search;
  }

  async function api(path, options = {}) {
    const response = await fetch(withPageIdentity(path), {
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || ('Request failed (' + response.status + ')'));
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  // Images go through the site's own media library; the stored value is the
  // delivery path the media API returns, never a browser-local data URL.
  async function uploadImage(file) {
    const form = new FormData();
    form.append('files', file);
    form.append('category', 'embed');
    form.append('folder', 'images');
    const response = await fetch('/api/admin/media', {method:'POST', body:form, credentials:'same-origin'});
    const payload = await response.json().catch(() => ({}));
    const asset = Array.isArray(payload.assets) ? payload.assets[0] : null;
    const url = asset && (asset.url || asset.delivery_url);
    if (!response.ok || !url) throw new Error(payload.error || 'Upload failed. Paste an image link instead.');
    return url;
  }

  async function refreshInstalled() {
    if (!canInstall) { installed = []; return {installed:[],can_install:false}; }
    const payload = await api('/api/admin/cms/pages/' + encodeURIComponent(pageSlug()) + '/catalog-resources');
    installed = Array.isArray(payload.installed) ? payload.installed : [];
    const availability = new Map((payload.catalog || []).map(entry=>[entry.key,entry]));
    const registered = new Map((payload.registered_embeds || []).map(entry=>[entry.key,entry]));
    catalog = catalog.map(app=>({
      ...app,
      installable: availability.get(app.key)?.installable === true,
      ...(registered.has(app.key) ? registered.get(app.key) : {}),
    }));
    catalogError = false;
    return payload;
  }

  function configure(key) {
    const existing = installedFor(key)[0] || null;
    if (existing?.settings) local.set(key, structuredClone(existing.settings));
    open(key, existing);
  }

  function renderPicker(term = '') {
    const root = pickerDialog.querySelector('[data-picker-results]');
    if (!root) return;
    const query = term.trim().toLowerCase();
    const filtered = catalog.filter(app =>
      Array.isArray(app.surfaces) && app.surfaces.includes('storefront_embed') &&
      (!query || [app.name,app.category,app.tagline,app.provider].join(' ').toLowerCase().includes(query)));
    const groups = new Map();
    for (const app of filtered) {
      const category = app.category || 'Other';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(app);
    }
    root.innerHTML = groups.size
      ? [...groups.entries()].map(([category, apps]) =>
        '<section class="ter-picker-group"><h3>'+esc(category)+'</h3><div class="ter-picker-grid">'+
        apps.map(app => {
          const count=installedFor(app.key).length;
          return '<button type="button" class="ter-picker-card" data-picker-configure="'+esc(app.key)+'">'+
            '<span class="ter-app-icon" aria-hidden="true">'+glyph(app.icon)+'</span>'+
            '<span class="ter-picker-copy"><strong>'+esc(app.name)+'</strong>'+
            '<small>'+esc(app.tagline||'')+'</small>'+
            '<em>'+esc(app.provider||'InnerAnimalMedia')+' · '+(count?'On this page':'Ready to configure')+'</em></span>'+
            '<span class="ter-picker-add">'+(canInstall ? (count?'Edit':'Add') : 'Preview')+'</span></button>';
        }).join('')+'</div></section>').join('')
      : '<p class="ter-picker-empty" role="status">No matching published embed types. Explore the App Store for more.</p>';
    root.querySelectorAll('[data-picker-configure]').forEach(button => button.addEventListener('click', () => {
      const key=button.dataset.pickerConfigure;
      pickerDialog.close();
      configure(key);
    }));
  }

  function openPicker() {
    pickerDialog.innerHTML =
      '<header class="ter-picker-head"><div><span>InnerAnimalMedia · Website apps</span>'+
      '<h2>Picked for your website</h2>'+
      '<p>'+(canInstall
        ? 'Configure a published embed before adding it to this page. Nothing is installed just by browsing.'
        : 'Preview available embeds. This theme draft needs a project-scoped installation adapter before any embed can be installed.')+'</p></div>'+
      '<button type="button" data-picker-dismiss aria-label="Close app picker">×</button></header>'+
      '<div class="ter-picker-search"><label for="ter-picker-query">Search apps</label>'+
      '<input id="ter-picker-query" type="search" placeholder="Search the available embeds" autocomplete="off"></div>'+
      '<div data-picker-results class="ter-picker-results"></div>'+
      '<footer class="ter-picker-footer"><span>More apps and integrations</span>'+
      '<a href="'+appStoreUrl+'" target="_blank" rel="noopener noreferrer">Discover more in the InnerAnimalMedia App Store ↗</a></footer>';
    pickerDialog.querySelector('[data-picker-dismiss]').addEventListener('click',()=>pickerDialog.close());
    pickerDialog.querySelector('#ter-picker-query').addEventListener('input',event=>renderPicker(event.target.value));
    renderPicker();
    pickerDialog.showModal();
    pickerDialog.querySelector('#ter-picker-query').focus();
  }

  function renderList() {
    const root = drawer.querySelector('[data-embed-list]');
    const installedRoot = drawer.querySelector('[data-embed-installed]');
    if (!root) return;
    const items = catalog.filter(app =>
      Array.isArray(app.surfaces) && app.surfaces.includes('storefront_embed') &&
      (!search || [app.name,app.category,app.tagline].join(' ').toLowerCase().includes(search)));
    root.innerHTML = items.length ? items.map(app => {
      const count = installedFor(app.key).length;
      return '<button type="button" class="ter-app-card'+(selected===app.key?' is-selected':'')+'" data-embed-open="'+esc(app.key)+'">'+
        '<span class="ter-app-icon" aria-hidden="true">'+
          glyph(app.icon)+'</span>'+
        '<span class="ter-app-copy"><strong>'+esc(app.name)+'</strong><small>'+esc(app.tagline)+'</small>'+
        '<span class="ter-app-meta">'+esc(app.category)+' · '+(count? (count+' installed') : (canInstall && app.installable ? 'Available to install' : 'Preview only'))+'</span></span></button>';
    }).join('') : '<p class="ter-muted">'+(catalogError ? 'Unable to verify storefront embed availability.' : (!canInstall ? 'Storefront embeds can be previewed here, but installation requires a site page editor.' : 'No matching storefront embeds. Try another search.'))+'</p>';
    root.querySelectorAll('[data-embed-open]').forEach(button => button.addEventListener('click', () => open(button.dataset.embedOpen)));
    if (installedRoot) {
      installedRoot.innerHTML = installed.length
        ? installed.map(item =>
          '<button type="button" class="ter-app-card" data-embed-instance="'+esc(item.section_key)+'">'+
            '<span class="ter-app-copy"><strong>'+esc(item.catalog_key || item.section_key)+'</strong>'+
            '<small>'+esc(item.section_key)+' · '+(item.enabled?'visible':'hidden')+'</small></span></button>'
        ).join('')
        : '<p class="ter-muted">No storefront embeds are installed on this page yet.</p>';
      installedRoot.querySelectorAll('[data-embed-instance]').forEach(button => {
        button.addEventListener('click', () => {
          const row = installed.find(item => item.section_key === button.dataset.embedInstance);
          if (row?.catalog_key) {
            local.set(row.catalog_key, structuredClone(row.settings || {}));
            open(row.catalog_key, row);
          }
        });
      });
    }
  }

  function open(key, instance = null) {
    const item = get(key);
    if (!item) return;
    selected=key;
    const {app,config:c}=item;
    const hasFields = Array.isArray(c.fields);
    const instances = installedFor(key);
    const chat = key === 'store_chat';
    (chat ? drawer : inspector).append(pane);
    pane.classList.toggle('ter-left-inspector',chat);
    pane.innerHTML =
      '<header class="ter-inspector-head"><div><strong>'+esc(app.name)+'</strong>'+
      '<small>'+(instance ? ('Installed · '+esc(instance.section_key)) : (instances.length ? (instances.length+' installed on this page') : 'Catalog template'))+'</small></div>'+
      '<button type="button" data-embed-close aria-label="Close embed inspector">×</button></header>'+
      '<div class="ter-inspector-scroll"><p class="ter-notice">'+(
        !canInstall
          ? 'Preview only. This Theme Project draft cannot install a site-owned CMS embed without a project-scoped installation adapter.'
          : instance
            ? 'Editing an installed CMS instance. Save writes through the page draft provider.'
            : 'Configure settings, then install into this page. Installation creates a persisted section and block identity.'
      )+'</p>'+
      (app.key==='customer_billing' ? '<p class="ter-notice">The account destination is resolved by the authorized site host, never entered through a theme. Publishing requires a working authenticated billing route.</p>' : '')+
      (chat ? chatSettings(app,c) : '<details open><summary>Content</summary>'+
      field('heading','Heading',c.heading||'')+field('subtitle','Supporting text',c.subtitle||'')+
      field('button_label','Button label',c.button_label||'')+
      (c.button_href!=null?field('button_href','Link target',c.button_href):'')+'</details>'+
      '<details open><summary>Placement and behavior</summary>'+
      checkbox('enabled','Show on storefront draft',!!c.enabled)+
      select('placement','Placement',c.placement||'inline',['inline','top','center','bottom-right','bottom-left'])+
      select('trigger','Trigger',c.trigger||'manual',['manual','immediate','delay','scroll','exit-intent'])+
      field('delay_ms','Delay (milliseconds)',Number(c.delay_ms)||0,'number','min="0" max="60000" step="100"')+
      (app.key==='customer_billing' ? '' : checkbox('dismissible','Dismissible',c.dismissible!==false))+'</details>'+
      '<details><summary>Appearance</summary>'+
      (app.key==='customer_billing'
        ? select('style','Presentation',c.style||'card',['card','inline'])+
          '<p class="ter-muted">Colors and typography follow the active site theme. No payment credentials are stored in CMS content.</p>'
        : field('background','Background',c.background||'#141414','color')+
          field('accent','Accent',c.accent||'#8b181b','color'))+'</details>'+
      (hasFields?'<details open><summary>Form and consent</summary>'+
        '<p class="ter-muted">Required fields are enforced for interactive preview and stored on the installed instance.</p>'+
        editableFields.map(name => {
          const included=(c.fields||[]).includes(name);
          const required=(c.required_fields||[]).includes(name);
          return '<div class="ter-form-row">'+checkbox('field:'+name,fieldLabel(name),included)+
            '<label class="ter-required">Required <input aria-label="'+esc(fieldLabel(name)+' required')+'" type="checkbox" data-embed-required="'+esc(name)+'"'+(required?' checked':'')+(included?'':' disabled')+'></label></div>';
        }).join('')+
        (app.key.startsWith('newsletter')?checkbox('double_opt_in','Double opt-in',c.double_opt_in!==false):'')+
        '</details>':''))+
      '<div class="ter-actions">'+
      (!canInstall ? '' : instance
        ? '<button type="button" data-embed-save-instance data-section-key="'+esc(instance.section_key)+'">Save instance</button>'+
          '<button type="button" data-embed-remove-instance data-section-key="'+esc(instance.section_key)+'">Remove</button>'
        : '<button type="button" data-embed-install>Install into page</button>')+
      '<button type="button" data-embed-preview>Open interactive preview</button>'+
      '<button type="button" data-embed-reset>Reset to manifest defaults</button></div>'+
      '<p class="ter-muted" data-embed-note role="status">'+(
        instance ? 'Installed CMS instance · edits persist on Save' : 'Template selected · not installed until you click Install'
      )+'</p></div>';
    pane.hidden=false;
    if(chat) inspector.querySelector('#te-inspector-body')?.removeAttribute('aria-hidden');
    else inspector.querySelector('#te-inspector-body')?.setAttribute('aria-hidden','true');
    pane.querySelector('[data-embed-close]').addEventListener('click',close);
    bindControls(item, instance);
    renderList();
    if(chat) pane.scrollIntoView?.({block:'start'});
    else if (matchMedia('(max-width: 700px)').matches) inspector.scrollIntoView({block:'start',behavior:'smooth'});
  }

  function bindControls({app,config:c}, instance) {
    pane.querySelectorAll('[data-embed-input],[data-embed-select]').forEach(input => {
      input.addEventListener('input', () => {
        const key=input.dataset.embedInput||input.dataset.embedSelect;
        let value=input.value;
        if(key==='delay_ms')value=Math.max(0,Math.min(60000,Number(value)||0));
        else if(key==='font_size'||key==='border_radius'||key==='heading_weight') {
          if(!input.validity.valid||!Number.isFinite(input.valueAsNumber))return;
          value=input.valueAsNumber;
        } else if(key==='featured_products') {
          value=[...new Set(value.split(',').map(id=>id.trim()).filter(id=>/^[a-z0-9_-]{1,160}$/i.test(id)))].slice(0,4);
        } else if(app.key==='store_chat' && ['background','font_color','accent','icon_color','icon_background'].includes(key)) {
          if(value&&!/^#[0-9a-f]{6}$/i.test(value))return;
        } else if(app.key==='store_chat' && key==='image') {
          value=value.trim().slice(0,500);
        } else value=value.slice(0, ['subtitle','greeting'].includes(key)?400:160);
        c[key]=value;
        note(instance ? 'Draft settings changed · Save to persist' : 'Template settings updated');
      });
    });
    pane.querySelectorAll('[data-embed-swatch]').forEach(input => input.addEventListener('input', () => {
      const key=input.dataset.embedSwatch;
      c[key]=input.value;
      const text=pane.querySelector('[data-embed-input="'+key+'"]');
      if(text)text.value=input.value;
      note(instance ? 'Draft settings changed · Save to persist' : 'Template settings updated');
    }));
    pane.querySelectorAll('[data-embed-color-clear]').forEach(button => button.addEventListener('click', () => {
      c[button.dataset.embedColorClear]='';
      open(app.key, instance);
      note('Using the theme color');
    }));
    pane.querySelectorAll('[data-embed-image-clear]').forEach(button => button.addEventListener('click', () => {
      c[button.dataset.embedImageClear]='';
      if(c.icon==='image')c.icon='chat_bubble';
      open(app.key, instance);
      note('Image removed');
    }));
    const takeImage = async (key,file) => {
      const status=pane.querySelector('[data-embed-image-note]');
      if(!file||!file.type.startsWith('image/')){if(status)status.textContent='Choose an image file.';return;}
      if(file.size>5*1024*1024){if(status)status.textContent='Choose an image under 5 MB.';return;}
      if(status)status.textContent='Uploading…';
      try{
        const url=await uploadImage(file);
        c[key]=url;
        if(key==='image'&&c.icon!=='image')c.icon='image';
        open(app.key, instance);
        note('Image added · '+(instance?'Save to persist':'Install to publish'));
      }catch(error){
        if(status)status.textContent=error.message||'Upload failed. Paste an image link instead.';
      }
    };
    pane.querySelectorAll('[data-embed-file]').forEach(input => input.addEventListener('change', () => {
      void takeImage(input.dataset.embedFile, input.files?.[0]);
    }));
    pane.querySelectorAll('[data-embed-drop]').forEach(zone => {
      const key=zone.dataset.embedDrop;
      zone.addEventListener('click',()=>pane.querySelector('[data-embed-file="'+key+'"]')?.click());
      zone.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();zone.click();}});
      zone.addEventListener('dragover',event=>{event.preventDefault();zone.classList.add('is-over');});
      zone.addEventListener('dragleave',()=>zone.classList.remove('is-over'));
      zone.addEventListener('drop',event=>{
        event.preventDefault();zone.classList.remove('is-over');
        void takeImage(key,event.dataTransfer?.files?.[0]);
      });
    });
    pane.querySelectorAll('[data-embed-check]').forEach(input => input.addEventListener('change', () => {
      const key=input.dataset.embedCheck;
      if(key.startsWith('field:')){
        const name=key.slice(6);
        c.fields=editableFields.filter(f=>f===name?input.checked:(c.fields||[]).includes(f));
        if(!input.checked)c.required_fields=(c.required_fields||[]).filter(f=>f!==name);
        open(app.key, instance);
        return;
      }
      c[key]=input.checked;
      note(instance ? 'Draft settings changed · Save to persist' : 'Template settings updated');
    }));
    pane.querySelectorAll('[data-embed-required]').forEach(input => input.addEventListener('change', () => {
      const name=input.dataset.embedRequired;
      const required=new Set(c.required_fields||[]);
      input.checked?required.add(name):required.delete(name);
      c.required_fields=[...required];
      note(instance ? 'Draft settings changed · Save to persist' : 'Required field selection updated');
    }));
    pane.querySelector('[data-embed-preview]')?.addEventListener('click',()=>preview(app.key));
    pane.querySelector('[data-embed-reset]')?.addEventListener('click',()=>{
      local.delete(app.key);open(app.key, instance);note('Defaults restored');
    });
    pane.querySelector('[data-embed-install]')?.addEventListener('click', () => void install(app.key));
    pane.querySelector('[data-embed-save-instance]')?.addEventListener('click', (event) => {
      void saveInstance(event.currentTarget.dataset.sectionKey, app.key);
    });
    pane.querySelector('[data-embed-remove-instance]')?.addEventListener('click', (event) => {
      void removeInstance(event.currentTarget.dataset.sectionKey, app.key);
    });
  }

  async function install(key) {
    if (!canInstall) return;
    if (busy) return;
    const item = get(key);
    if (!item) return;
    busy = true;
    note('Installing into page…');
    try {
      const result = await api('/api/admin/cms/pages/' + encodeURIComponent(pageSlug()) + '/catalog-resources', {
        method: 'POST',
        body: JSON.stringify({ catalogKey: key, settings: item.config }),
      });
      await refreshInstalled();
      const row = installed.find(entry => entry.section_key === result.section_key) || null;
      open(key, row);
      note('Installed as ' + result.section_key + ' · draft saved');
      window.dispatchEvent(new CustomEvent('theme-editor:catalog-installed', { detail: result }));
    } catch (error) {
      note(error.message || 'Install failed');
    } finally {
      busy = false;
      renderList();
    }
  }

  async function saveInstance(sectionKey, catalogKey) {
    if (!canInstall) return;
    if (busy || !sectionKey) return;
    const item = get(catalogKey);
    if (!item) return;
    busy = true;
    note('Saving instance…');
    try {
      const content = {
        ...structuredClone(item.config),
        'embed-root': structuredClone(item.config),
        __editor: {
          templateKey: 'storefront_embed',
          catalogKey,
          definitionKey: catalogKey,
          catalogLabel: item.app.name,
          source: 'catalog-install',
          visibility: { enabled: item.config.enabled !== false },
          blocks: [{ id: 'embed-root', templateKey: catalogKey, enabled: item.config.enabled !== false }],
        },
      };
      await api('/api/admin/cms/pages/' + encodeURIComponent(pageSlug()) + '/sections/' + encodeURIComponent(sectionKey), {
        method: 'PUT',
        body: JSON.stringify({ content }),
      });
      await refreshInstalled();
      const row = installed.find(entry => entry.section_key === sectionKey) || null;
      open(catalogKey, row);
      note('Saved · reload will restore these settings');
      window.dispatchEvent(new CustomEvent('theme-editor:catalog-saved', { detail: { section_key: sectionKey, catalog_key: catalogKey } }));
    } catch (error) {
      note(error.message || 'Save failed');
    } finally {
      busy = false;
      renderList();
    }
  }

  async function removeInstance(sectionKey, catalogKey) {
    if (!canInstall) return;
    if (busy || !sectionKey) return;
    busy = true;
    note('Removing instance…');
    try {
      await api('/api/admin/cms/pages/' + encodeURIComponent(pageSlug()) + '/sections/' + encodeURIComponent(sectionKey), {
        method: 'DELETE',
      });
      await refreshInstalled();
      open(catalogKey);
      note('Removed from page draft');
      window.dispatchEvent(new CustomEvent('theme-editor:catalog-removed', { detail: { section_key: sectionKey } }));
    } catch (error) {
      note(error.message || 'Remove failed');
    } finally {
      busy = false;
      renderList();
    }
  }

  // Preview the registry-resolved, hash-verified artifact in an opaque-origin
  // sandbox. The CMS editor never imports executable release code into itself.
  async function previewRegisteredEmbed(item) {
    const {app,config:c}=item;
    dialog.innerHTML='<div class="ter-dialog-head"><div><small>AgentSam · Release preview</small><strong>'+esc(app.name)+'</strong>'+
      '</div><button type="button" data-embed-dismiss aria-label="Close preview">×</button></div>'+
      '<div class="ter-dialog-content"><p role="status">Loading the registered component…</p></div>';
    dialog.querySelector('[data-embed-dismiss]').addEventListener('click',()=>dialog.close());
    dialog.showModal();
    const body=dialog.querySelector('.ter-dialog-content');
    try{
      const entry=await api('/api/admin/cms/pages/'+encodeURIComponent(pageSlug())+'/catalog-resources/'+encodeURIComponent(app.key)+'/preview');
      if(typeof entry.source!=='string'||!/^agentsam-[a-z0-9-]+$/.test(entry.element))throw Error('Invalid component artifact');
      const frame=document.createElement('iframe');
      frame.setAttribute('sandbox','allow-scripts allow-forms');
      frame.title=app.name+' interactive preview';
      frame.style.cssText='display:block;width:100%;height:550px;max-height:65vh;border:0;background:#f3f4f6;border-radius:10px';
      const scriptJson=value=>JSON.stringify(value).replace(/</g,'\\u003c');
      frame.srcdoc='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
        '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;unsafe-inline&apos;; style-src &apos;unsafe-inline&apos;; img-src https: data:; connect-src &apos;none&apos;; form-action &apos;none&apos;; base-uri &apos;none&apos;">'+
        '<style>body{margin:0;font:14px system-ui;color:#495365;padding:20px}p{max-width:360px;line-height:1.5}</style></head><body><p>Interactive draft preview. Messages stay in this frame.</p>'+
        '<script>'+entry.source.replace(/<\/script/gi,'<\\/script')+
        '\n;const element=document.createElement('+scriptJson(entry.element)+');element.submitMessage=async()=>({id:"preview",status:"received"});element.setAttribute("config",JSON.stringify('+scriptJson({...c,enabled:true})+'));document.body.append(element);<\/script></body></html>';
      const note=document.createElement('p');
      note.textContent=entry.previewOnly?'Draft release · no production delivery':'Isolated preview · no production delivery';
      body.replaceChildren(note,frame);
    }catch(error){body.textContent=error.message||'Registered artifact unavailable.';}
    return true;
  }

  async function preview(key) {
    const item=get(key);
    if(!item)return;
    if(item.app.registry_required||item.app.registration){await previewRegisteredEmbed(item);return;}
    const {app,config:c}=item;
    const fields=Array.isArray(c.fields)?c.fields.filter(f=>editableFields.includes(f)):[];
    const required=new Set(c.required_fields||[]);
    dialog.innerHTML='<div class="ter-dialog-head"><div><small>AgentSam · Interactive preview</small><strong>'+esc(app.name)+'</strong>'+
      '</div><button type="button" data-embed-dismiss aria-label="Close preview">×</button></div>'+
      '<div class="ter-dialog-content" style="--ter-surface:'+esc(/^#[0-9a-f]{6}$/i.test(c.background)?c.background:'#141414')+
        ';--ter-accent:'+esc(/^#[0-9a-f]{6}$/i.test(c.accent)?c.accent:'#8b181b')+'">'+
        '<h2>'+esc(c.heading||app.name)+'</h2><p>'+esc(c.greeting||c.subtitle||'')+'</p>'+
        (key==='customer_billing'
          ? '<button type="button" disabled aria-disabled="true">'+esc(c.button_label||'View billing')+'</button>'+
            '<p role="status">Preview only. The account host must provide an authenticated billing destination before visitors can open invoices.</p>'
          : fields.length?'<form data-embed-form novalidate>'+
          fields.map(name => '<label>'+esc(fieldLabel(name))+(required.has(name)?' *':'')+
            (name==='message'?'<textarea name="message" rows="3" '+(required.has(name)?'required':'')+'></textarea>':
            '<input type="'+(name==='email'?'email':'text')+'" name="'+esc(name)+'" '+(required.has(name)?'required':'')+'>')+'</label>').join('')+
          '<button type="submit">'+esc(c.button_label||'Submit')+'</button>'+
          '<p role="status" data-embed-validation>Preview validation only · submissions are not sent from this dialog</p></form>':
          '<button type="button" data-embed-dismiss>'+esc(c.button_label||c.label||'Explore')+'</button>')+
        '</div><p class="ter-dialog-footer">Interactive preview of the selected settings. Installation uses the CMS save path.</p>';
    dialog.querySelectorAll('[data-embed-dismiss]').forEach(button => button.addEventListener('click',()=>dialog.close()));
    dialog.querySelector('[data-embed-form]')?.addEventListener('submit',event=>{
      event.preventDefault();
      const form=event.currentTarget;
      const status=form.querySelector('[data-embed-validation]');
      const missing=fields.find(field => required.has(field) && !String(form.elements.namedItem(field)?.value||'').trim());
      if(missing){status.textContent=fieldLabel(missing)+' is required.';return;}
      const email=form.elements.namedItem('email')?.value?.trim();
      if(email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){status.textContent='Enter a valid email address.';return;}
      status.textContent='Preview validation passed. No information was sent.';
    });
    dialog.showModal();
  }

  async function boot() {
    const empty=drawer.querySelector('#te-embed-empty');
    if (empty) empty.remove();
    const searchInput=drawer.querySelector('#te-embed-search');
    drawer.insertAdjacentHTML('beforeend',
      '<div class="ter-picker-launch"><button type="button" data-open-embed-picker>+ Add apps</button>'+
      '<a href="'+appStoreUrl+'" target="_blank" rel="noopener noreferrer">Browse App Store ↗</a></div>'+
      '<div class="ter-catalog-label">Installed on this page</div><div data-embed-installed role="group" aria-label="Installed storefront embeds"></div>'+
      '<div class="ter-catalog-label">Available storefront components <span>Catalog</span></div>'+
      '<div data-embed-list role="group" aria-label="Available storefront embed types"></div>'+
      '<p class="ter-catalog-foot">Templates become installed CMS instances with their own section and block identities.</p>');
    drawer.querySelector('[data-open-embed-picker]').addEventListener('click',openPicker);
    if(searchInput)searchInput.placeholder='Search storefront components';
    searchInput?.addEventListener('input',event => {
      search=event.target.value.toLowerCase().trim();
      renderList();
    });
    try{
      const response=await fetch('/admin/theme-editor/embed-catalog.json',{credentials:'same-origin'});
      if(!response.ok)throw Error('Catalog unavailable');
      const data=await response.json();
      if(data.schema!=='agentsam.theme-embed-ui-catalog.v1' || !Array.isArray(data.apps))throw Error('Invalid catalog');
      catalog=data.apps.filter(app=>app.key && app.name && app.default_config &&
        Array.isArray(app.surfaces) && app.surfaces.includes('storefront_embed'))
        .map(app=>({...app,installable:false}));
      if (canInstall) {
        try { await refreshInstalled(); }
        catch { installed = []; catalogError = true; catalog = catalog.map(app=>({...app,installable:false})); }
      }
      renderList();
    }catch{
      catalogError = true;
      drawer.querySelector('[data-embed-list]').innerHTML=
        '<p role="status" class="ter-muted">Unable to load the packaged storefront embed catalog. Installed components were not changed.</p>';
    } finally {
      catalogReady = true;
      openMarketplaceHandoff();
      window.dispatchEvent(new CustomEvent('theme-editor:embed-catalog-ready'));
    }
  }
  document.querySelectorAll('[data-drawer-mode]').forEach(button=>button.addEventListener('click',()=>{
    if(button.dataset.drawerMode!=='app-embeds')close();
  }));
  document.addEventListener('theme-editor:selection',close);
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  pickerDialog.addEventListener('click',event=>{if(event.target===pickerDialog)pickerDialog.close();});
  window.ThemeEmbedReview={
    getCatalog:()=>catalog.filter(app=>app.surfaces?.includes('storefront_embed')).map(app=>app.key),
    getCatalogEntries:()=>catalog.filter(app=>app.surfaces?.includes('storefront_embed')).map(app=>({
      key:app.key,name:app.name,category:app.category,tagline:app.tagline,icon:app.icon,
      surfaces:Array.isArray(app.surfaces)?app.surfaces.slice():[],
      installable:canInstall && app.installable === true,
    })),
    getDraft:key=>get(key)?.config||null,
    getInstalled:()=>installed.slice(),
    isCatalogReady:()=>catalogReady,
    hasCatalogError:()=>catalogError,
    configure,
    open,close,preview,install,openPicker,refreshInstalled,
    isPreviewOnly:!canInstall,
  };
  void boot();
})();
