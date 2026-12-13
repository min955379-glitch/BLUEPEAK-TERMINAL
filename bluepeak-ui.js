(function(){
  const q=(selector,root=document)=>root.querySelector(selector);
  let stack;
  function ensureStack(){if(stack?.isConnected)return stack;stack=document.createElement('div');stack.className='bp-toast-stack';stack.setAttribute('aria-label','Notifications');document.body.append(stack);return stack}
  function toast(kind,title,message,{duration=5200}={}){const host=ensureStack(),item=document.createElement('section');item.className='bp-toast';item.dataset.kind=kind;item.setAttribute('role',kind==='error'?'alert':'status');const icon=document.createElement('span');icon.className='bp-toast-icon';icon.setAttribute('aria-hidden','true');icon.textContent=kind==='error'?'!':kind==='warning'?'!':'✓';const body=document.createElement('div'),heading=document.createElement('div'),copy=document.createElement('div');heading.className='bp-toast-title';heading.textContent=title;copy.className='bp-toast-message';copy.textContent=message||'';body.append(heading,copy);const close=document.createElement('button');close.type='button';close.className='bp-toast-close';close.setAttribute('aria-label','Dismiss notification');close.textContent='×';const progress=document.createElement('i');progress.className='bp-toast-progress';progress.style.setProperty('--toast-duration',`${duration}ms`);item.append(icon,body,close,progress);host.append(item);const dismiss=()=>{item.remove();if(!host.children.length){host.remove();stack=null}};close.addEventListener('click',dismiss);const timer=setTimeout(dismiss,duration);item.addEventListener('mouseenter',()=>{clearTimeout(timer);progress.style.animationPlayState='paused'});return{dismiss}}
  window.bpToast={success:(title,message,opts)=>toast('success',title,message,opts),warning:(title,message,opts)=>toast('warning',title,message,opts),error:(title,message,opts)=>toast('error',title,message,opts)};
  function make(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el}
  window.bpConfirm=function({title='Confirm action',message='',user={},confirmLabel='Confirm',busyLabel='Saving…',danger=false,requireText='',onConfirm=()=>true}={}){return new Promise(resolve=>{const dialog=make('dialog','bp-dialog');dialog.setAttribute('aria-modal','true');dialog.setAttribute('aria-labelledby','bp-dialog-title');const panel=make('div','bp-dialog-content'),icon=make('div','bp-dialog-icon',danger?'!':'›');icon.setAttribute('aria-hidden','true');const h=make('h2','bp-dialog-title',title),copy=make('p','bp-dialog-copy',message);panel.append(icon,h,copy);if(user.username||user.email||user.role){const summary=make('dl','bp-dialog-summary');for(const [label,value] of [['Username',user.username||'—'],['Email',user.email||'—'],['Role',user.role||'—']]){const group=document.createElement('div'),dt=make('dt','',label),dd=make('dd','',value);group.append(dt,dd);summary.append(group)}panel.append(summary)}let verify=null;if(requireText){const field=make('label','bp-field','Type the exact confirmation to continue');verify=make('input','bp-mono');verify.autocomplete='off';verify.spellcheck=false;verify.setAttribute('aria-label','Exact confirmation text');const hint=make('small','bp-dialog-hint',`Required: ${requireText}`);field.append(verify,hint);panel.append(field)}const actions=make('div','bp-dialog-actions'),cancel=make('button','bp-button','Cancel'),submit=make('button',`bp-button ${danger?'danger':'primary'}`,confirmLabel);cancel.type=submit.type='button';actions.append(cancel,submit);panel.append(actions);dialog.append(panel);document.body.append(dialog);let settled=false;const finish=value=>{if(settled)return;settled=true;if(dialog.open)dialog.close();dialog.remove();resolve(value)};cancel.addEventListener('click',()=>finish({confirmed:false}));dialog.addEventListener('cancel',event=>{event.preventDefault();finish({confirmed:false})});dialog.addEventListener('click',event=>{if(event.target===dialog)finish({confirmed:false})});if(verify){submit.disabled=true;verify.addEventListener('input',()=>{submit.disabled=verify.value!==requireText})}submit.addEventListener('click',async()=>{if(submit.disabled)return;submit.disabled=true;cancel.disabled=true;submit.textContent=busyLabel;try{const result=await onConfirm();finish({confirmed:true,result})}catch(error){submit.disabled=false;cancel.disabled=false;submit.textContent=confirmLabel;window.bpToast.error('Action failed',error?.message||'Please try again.')}});dialog.addEventListener('keydown',event=>{if(event.key!=='Tab')return;const focusable=[...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled)')];if(!focusable.length)return;const first=focusable[0],last=focusable[focusable.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}});dialog.showModal();(verify||cancel).focus()})};
  function initializeTheme(){
    const THEME_SUN='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
    const THEME_MOON='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    function syncButtons(theme){document.querySelectorAll('[data-bp-theme-toggle]').forEach(button=>{if(button.hasAttribute('data-bp-theme-compact')){button.innerHTML=theme==='dark'?THEME_SUN:THEME_MOON}else{button.textContent=theme==='dark'?'☼ Light mode':'☾ Dark mode'}button.setAttribute('aria-label',theme==='dark'?'Switch to light mode':'Switch to dark mode');button.setAttribute('title',theme==='dark'?'Switch to light mode':'Switch to dark mode');button.setAttribute('aria-pressed',String(theme==='light'))})}
    function setTheme(value,{persist=true,dispatch=true}={}){const theme=value==='light'?'light':'dark';document.documentElement.setAttribute('data-theme',theme);document.body.classList.toggle('light-mode',theme==='light');document.body.classList.toggle('dark-mode',theme==='dark');document.body.classList.toggle('light',theme==='light');if(persist)try{localStorage.setItem('bp-theme',theme)}catch(e){};syncButtons(theme);if(dispatch)window.dispatchEvent(new CustomEvent('bp-theme-change',{detail:{theme}}));return theme}
    window.BluePeakTheme={get theme(){return document.documentElement.getAttribute('data-theme')==='light'?'light':'dark'},setTheme,toggle(){return setTheme(this.theme==='dark'?'light':'dark')}};
    let theme=document.documentElement.getAttribute('data-theme');
    if(theme!=='light'&&theme!=='dark'){try{theme=localStorage.getItem('bp-theme')||'dark'}catch(e){theme='dark'}}
    if((q('#login')||q('#f'))&&!q('[data-bp-theme-toggle]')){const button=make('button','bp-theme-toggle','');button.type='button';button.dataset.bpThemeToggle='';button.setAttribute('aria-label','Switch color theme');document.body.append(button)}
    setTheme(theme,{persist:false,dispatch:true});
    document.querySelectorAll('[data-bp-theme-toggle]').forEach(button=>{button.type='button';button.classList.add('bp-theme-toggle');if(button.dataset.bpThemeBound)return;button.dataset.bpThemeBound='true';button.addEventListener('click',()=>window.BluePeakTheme.toggle())});
    syncButtons(theme);
  }
  function initializePasswords(root=document){root.querySelectorAll('input[type=password]').forEach(input=>{if(input.dataset.bpToggle)return;input.dataset.bpToggle='true';const wrapper=make('span','bp-password-field-wrap');input.parentNode.insertBefore(wrapper,input);wrapper.append(input);const button=make('button','bp-password-toggle','Show');button.type='button';button.setAttribute('aria-label','Show password');button.setAttribute('aria-pressed','false');wrapper.append(button);button.addEventListener('click',()=>{const visible=input.type==='password';input.type=visible?'text':'password';button.textContent=visible?'Hide':'Show';button.setAttribute('aria-label',visible?'Hide password':'Show password');button.setAttribute('aria-pressed',String(visible));input.focus()})})}
  function createSelectMenuManager(){
    const records=new Set();let active=null;
    const closeAll=()=>{if(active){active.menu.classList.remove('is-open');active.menu.hidden=true;active.control.setAttribute('aria-expanded','false');active=null}for(const record of records)record.control.setAttribute('aria-expanded','false')};
    const register=record=>{records.add(record);if(!active){record.menu.classList.remove('is-open');record.menu.hidden=true}record.control.setAttribute('aria-expanded','false')};
    const open=record=>{if(record.control.disabled)return;if(active===record){closeAll();return}closeAll();active=record;record.menu.hidden=false;record.menu.classList.add('is-open');record.control.setAttribute('aria-expanded','true')};
    return{register,open,closeAll,getOpenCount:()=>active?1:0,get active(){return active}};
  }
  const selectMenuManager=createSelectMenuManager(),selectSyncMap=new WeakMap();let selectPortal=null,selectBackdrop=null,selectList=null,selectControlSeq=0;
  function isMobileSelectViewport(){const coarse=Boolean(window.matchMedia?.('(pointer: coarse)').matches);return window.innerWidth<=760||(coarse&&window.innerWidth<=1024)}
  function syncSelect(select){const fn=select&&selectSyncMap.get(select);if(fn)fn()}
  function syncSelects(root=document){if(!root)return;if(root.tagName==='SELECT')syncSelect(root);root.querySelectorAll?.('select').forEach(syncSelect)}
  function syncActiveSelectPosition(event){
    const active=selectMenuManager.active;
    if(!active||!selectPortal||selectPortal.hidden)return;
    if(event?.type==='scroll'&&event.target&&(event.target===selectPortal||selectPortal.contains?.(event.target)))return;
    const rect=active.control.getBoundingClientRect?.();
    if(rect&&typeof rect.top==='number'&&typeof rect.height==='number'&&(rect.bottom<0||rect.top>window.innerHeight||rect.right<0||rect.left>window.innerWidth)){closeAllSelectMenus();return}
    positionSelectPortal(active.control);
  }
  function ensureSelectPortal(){
    if(selectPortal?.isConnected)return;
    selectBackdrop=make('button','bp-select-backdrop');
    selectBackdrop.setAttribute('popover','manual');
    selectBackdrop.type='button';
    selectBackdrop.setAttribute('aria-label','Close dropdown menu');
    selectBackdrop.hidden=true;
    selectPortal=make('div','bp-select-menu');
    selectPortal.setAttribute('popover','manual');
    selectPortal.id='bp-shared-select-menu';
    selectPortal.hidden=true;
    if(typeof selectPortal.hidePopover==='function'){try{selectPortal.hidePopover()}catch(e){}}
    selectList=make('div','bp-select-options');
    selectList.id='bp-shared-select-options';
    selectList.setAttribute('role','listbox');
    selectList.setAttribute('aria-label','Options');
    const header=make('div','bp-select-sheet-header');
    header.dataset.bpSelectHeader='';
    const title=make('strong','bp-select-sheet-title','Select an option');
    title.dataset.bpSelectTitle='';
    const close=make('button','bp-select-sheet-close','✕ Close');
    close.type='button';
    close.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();closeAllSelectMenus({restoreFocus:true})});
    header.append(title,close);
    selectPortal.append(header,selectList);
    document.body.append(selectBackdrop,selectPortal);
    selectBackdrop.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();closeAllSelectMenus({ignoreRecent:true,restoreFocus:true})});
    selectList.addEventListener('keydown',event=>{
      if(event.key==null)return;
      const options=[...selectPortal.querySelectorAll('[role="option"]')].filter(el=>!el.disabled);
      if(!options.length){if(event.key==='Escape'){event.preventDefault();closeAllSelectMenus({restoreFocus:true})}return}
      const current=options.indexOf(document.activeElement);
      let next=current;
      if(event.key==='ArrowDown')next=current<0?0:Math.min(options.length-1,current+1);
      else if(event.key==='ArrowUp')next=current<0?options.length-1:Math.max(0,current-1);
      else if(event.key==='Home')next=0;
      else if(event.key==='End')next=options.length-1;
      else if(event.key==='Escape'){event.preventDefault();closeAllSelectMenus({restoreFocus:true});return}
      else if(event.key==='Enter'||event.key===' '){event.preventDefault();options[current]?.click();return}
      else return;
      event.preventDefault();
      options[next]?.focus();
    });
    document.addEventListener('click',event=>{
      const active=selectMenuManager.active;
      if(!active)return;
      if(active.wrapper?.contains?.(event.target)||selectPortal.contains(event.target))return;
      const clickedLabel=event.target.closest?.('label');
      if(clickedLabel&&active.control.id&&clickedLabel.htmlFor===active.control.id)return;
      const mobile=selectPortal.classList.contains('is-mobile');
      closeAllSelectMenus({ignoreRecent:mobile});
    });
    document.addEventListener('keydown',event=>{if(event.key==='Escape'&&selectMenuManager.active){event.preventDefault();closeAllSelectMenus({restoreFocus:true})}});
    window.addEventListener('resize',syncActiveSelectPosition);
    window.addEventListener('scroll',syncActiveSelectPosition,true);
  }
  function closeAllSelectMenus({ignoreRecent=false,restoreFocus=false}={}){
    if(ignoreRecent&&Date.now()-(window.__bpSelectLastOpenedAt||0)<350)return;
    const controlToFocus=restoreFocus?selectMenuManager.active?.control:null;
    selectMenuManager.closeAll();
    if(selectBackdrop){
      selectBackdrop.hidden=true;
      if(typeof selectBackdrop.hidePopover==='function'){try{selectBackdrop.hidePopover()}catch(e){}}
    }
    if(selectPortal){
      selectPortal.hidden=true;
      if(typeof selectPortal.hidePopover==='function'){try{selectPortal.hidePopover()}catch(e){}}
      selectPortal.replaceChildren(selectPortal.querySelector('[data-bp-select-header]'),selectList);
      selectList?.replaceChildren();
      if(document.body&&selectPortal.parentNode!==document.body){
        document.body.append(selectBackdrop,selectPortal);
      }
    }
    document.body?.classList.remove('bp-select-open');
    controlToFocus?.focus?.();
  }
  function isPopoverOpen(el){try{return Boolean(el?.matches?.(':popover-open'))}catch{return false}}
  function positionSelectPortal(control){
    if(!selectPortal)return;
    const host=control?.closest?.('dialog[open]')||document.body;
    if(host&&selectPortal.parentNode!==host){
      if(typeof selectPortal.hidePopover==='function'&&isPopoverOpen(selectPortal)){try{selectPortal.hidePopover()}catch(e){}}
      if(typeof selectBackdrop.hidePopover==='function'&&isPopoverOpen(selectBackdrop)){try{selectBackdrop.hidePopover()}catch(e){}}
      host.append(selectBackdrop,selectPortal);
    }
    const mobile=isMobileSelectViewport();
    selectPortal.classList.toggle('is-mobile',mobile);
    selectBackdrop.hidden=!mobile;
    if(mobile){
      if(typeof selectBackdrop.showPopover==='function'&&!isPopoverOpen(selectBackdrop)){
        if(typeof selectPortal.hidePopover==='function'&&isPopoverOpen(selectPortal)){try{selectPortal.hidePopover()}catch(e){}}
        try{selectBackdrop.showPopover()}catch(e){}
      }
    }else{
      if(typeof selectBackdrop.hidePopover==='function'&&isPopoverOpen(selectBackdrop)){try{selectBackdrop.hidePopover()}catch(e){}}
    }
    if(typeof selectPortal.showPopover==='function'&&!isPopoverOpen(selectPortal)){try{selectPortal.showPopover()}catch(e){}}
    if(mobile){
      selectPortal.setAttribute('role','dialog');
      selectPortal.setAttribute('aria-modal','true');
      selectPortal.style.left='';
      selectPortal.style.top='';
      selectPortal.style.width='';
      return;
    }
    selectPortal.removeAttribute('role');
    selectPortal.removeAttribute('aria-modal');
    const rect=control.getBoundingClientRect();
    const rawWidth=Math.max(rect.width||0,190);
    const width=Math.min(rawWidth,Math.max(120,window.innerWidth-16));
    const left=Math.max(8,Math.min(rect.left||0,window.innerWidth-width-8));
    selectPortal.style.width=`${width}px`;
    selectPortal.style.left=`${left}px`;
    const measured=selectPortal.getBoundingClientRect?.().height||selectPortal.offsetHeight||selectPortal.scrollHeight||0;
    const menuHeight=Math.min(measured>0?measured:280,280);
    const rectTop=typeof rect.top==='number'?rect.top:((rect.bottom||0)-(rect.height||40));
    const rectBottom=typeof rect.bottom==='number'?rect.bottom:(rectTop+(rect.height||40));
    const spaceBelow=window.innerHeight-rectBottom-8;
    const spaceAbove=rectTop-8;
    const fitsBelow=rectBottom+4+menuHeight<=window.innerHeight-8;
    const fitsAbove=rectTop-4-menuHeight>=8;
    let top;
    if(fitsBelow){
      top=rectBottom+4;
    }else if(fitsAbove||spaceAbove>spaceBelow){
      top=Math.max(8,rectTop-menuHeight-4);
    }else{
      top=Math.max(8,Math.min(rectBottom+4,window.innerHeight-menuHeight-8));
    }
    selectPortal.style.top=`${top}px`;
  }
  function initializeSelects(root=document){
    ensureSelectPortal();
    const selects=[...root.querySelectorAll('select:not([multiple]):not([data-native-select])')];
    if(root.matches?.('select:not([multiple]):not([data-native-select])'))selects.unshift(root);
    selects.forEach(select=>{
      if(select.dataset.bpCustomSelect)return;
      select.dataset.bpCustomSelect='true';
      const wrapper=make('span','bp-select-wrap'),control=make('button','bp-select-control bp-select-trigger');
      control.type='button';
      let controlId=select.id?`${select.id}-control`:`bp-select-control-${++selectControlSeq}`;
      while(document.getElementById?.(controlId))controlId=`${select.id||'bp-select'}-control-${++selectControlSeq}`;
      control.id=controlId;
      control.setAttribute('role','combobox');
      control.setAttribute('aria-haspopup','listbox');
      control.setAttribute('aria-expanded','false');
      control.setAttribute('aria-controls',selectList.id);
      const escId=select.id?(typeof CSS!=='undefined'&&CSS.escape?CSS.escape(select.id):select.id):'';
      const labelEl=select.closest('label');
      const sourceLabel=select.labels?.[0]||labelEl||(escId?document.querySelector?.(`label[for="${escId}"]`):null);
      const strongText=sourceLabel?.querySelector?.('b, strong')?.textContent?.trim()||'';
      const directText=sourceLabel?Array.from(sourceLabel.childNodes||[]).filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').trim():'';
      const label=select.getAttribute('aria-label')||strongText||directText||String(sourceLabel?.textContent||'').trim()||'Select an option';
      control.setAttribute('aria-label',label);
      select.classList.add('bp-select-native');
      select.setAttribute('aria-hidden','true');
      select.tabIndex=-1;
      select.style.setProperty('position','absolute','important');
      select.style.setProperty('width','1px','important');
      select.style.setProperty('height','1px','important');
      select.style.setProperty('opacity','0','important');
      select.style.setProperty('pointer-events','none','important');
      if(labelEl){
        labelEl.htmlFor=control.id;
        labelEl.setAttribute('for',control.id);
        if(!labelEl.dataset.bpSelectGuard){
          labelEl.dataset.bpSelectGuard='true';
          labelEl.addEventListener('click',event=>{if(event.target===control||event.target.closest?.('.bp-select-wrap')){event.preventDefault();event.stopPropagation()}});
        }
        if(labelEl.contains(select)&&labelEl.parentNode){
          const trailing=[];let seenSelect=false;
          for(const child of [...(labelEl.children||[])]){if(child===select){seenSelect=true;continue}if(seenSelect)trailing.push(child)}
          const field=make('div','bp-field');
          if(labelEl.classList?.contains('setting-row')){labelEl.classList.remove('setting-row');field.classList.add('bp-field-row','setting-row')}
          labelEl.parentNode.insertBefore(field,labelEl);
          field.append(labelEl,wrapper,...trailing);
        }else{
          select.parentNode.insertBefore(wrapper,select);
        }
      }else{
        select.parentNode.insertBefore(wrapper,select);
        if(escId&&document.querySelectorAll){
          document.querySelectorAll(`label[for="${escId}"]`).forEach(ext=>{ext.htmlFor=control.id;ext.setAttribute('for',control.id)});
        }
      }
      wrapper.append(select,control);
      const sync=()=>{control.textContent=select.selectedOptions?.[0]?.textContent||select.options?.[select.selectedIndex]?.textContent||'Select…';control.disabled=!!select.disabled};
      selectSyncMap.set(select,sync);
      const valueDesc=typeof HTMLSelectElement!=='undefined'?Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value'):null;
      if(valueDesc&&valueDesc.get&&valueDesc.set&&!select.dataset.bpValueHooked){
        select.dataset.bpValueHooked='true';
        Object.defineProperty(select,'value',{configurable:true,enumerable:valueDesc.enumerable,get(){return valueDesc.get.call(this)},set(next){valueDesc.set.call(this,next);sync()}});
      }
      const indexDesc=typeof HTMLSelectElement!=='undefined'?Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'selectedIndex'):null;
      if(indexDesc&&indexDesc.get&&indexDesc.set&&!select.dataset.bpIndexHooked){
        select.dataset.bpIndexHooked='true';
        Object.defineProperty(select,'selectedIndex',{configurable:true,enumerable:indexDesc.enumerable,get(){return indexDesc.get.call(this)},set(next){indexDesc.set.call(this,next);sync()}});
      }
      const record={select,control,menu:selectPortal,wrapper,label,sync};
      selectMenuManager.register(record);
      const choose=index=>{if(index<0||index>=select.options.length)return;select.selectedIndex=index;sync();select.dispatchEvent(new Event('change',{bubbles:true}));closeAllSelectMenus({restoreFocus:true})};
      const open=()=>{
        if(select.disabled)return;
        const header=selectPortal.querySelector('[data-bp-select-header]');
        selectPortal.replaceChildren(header,selectList);
        selectList.replaceChildren();
        selectPortal.querySelector('[data-bp-select-title]').textContent=label;
        selectList.setAttribute('aria-label',label);
        selectPortal.setAttribute('aria-label',label);
        [...select.options].forEach((option,index)=>{
          const item=make('button','bp-select-option',option.textContent);
          item.type='button';
          item.setAttribute('role','option');
          item.setAttribute('aria-selected',String(index===select.selectedIndex));
          item.tabIndex=index===select.selectedIndex?0:-1;
          item.dataset.index=String(index);
          item.disabled=option.disabled;
          item.addEventListener('click',()=>choose(index));
          selectList.append(item);
        });
        if(selectMenuManager.active&&selectMenuManager.active!==record){
          if(typeof selectPortal.hidePopover==='function'&&isPopoverOpen(selectPortal)){try{selectPortal.hidePopover()}catch(e){}}
          if(typeof selectBackdrop?.hidePopover==='function'&&isPopoverOpen(selectBackdrop)){try{selectBackdrop.hidePopover()}catch(e){}}
        }
        selectMenuManager.open(record);
        positionSelectPortal(control);
        const openedAt=Date.now();
        selectPortal.dataset.openedAt=String(openedAt);
        window.__bpSelectLastOpenedAt=openedAt;
        document.body?.classList.add('bp-select-open');
        const selectedOption=selectPortal.querySelector('[aria-selected="true"]');
        (selectedOption&&!selectedOption.disabled?selectedOption:[...selectPortal.querySelectorAll('[role="option"]')].find(el=>!el.disabled))?.focus();
      };
      control.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();selectMenuManager.active===record?closeAllSelectMenus({restoreFocus:true}):open()});
      control.addEventListener('keydown',event=>{
        if(event.key==null)return;
        if(['ArrowDown','ArrowUp','Enter',' '].includes(event.key)){
          event.preventDefault();
          const wasClosed=selectMenuManager.active!==record;
          if(wasClosed)open();
          const options=[...selectPortal.querySelectorAll('[role="option"]')].filter(el=>!el.disabled);
          if(!options.length)return;
          if(wasClosed){
            if(event.key==='ArrowUp'&&!selectPortal.querySelector('[aria-selected="true"]'))options[options.length-1]?.focus();
            return;
          }
          const at=options.indexOf(document.activeElement);
          const next=at<0?(event.key==='ArrowUp'?options.length-1:0):Math.max(0,Math.min(options.length-1,at+(event.key==='ArrowUp'?-1:1)));
          options[next]?.focus();
        }else if(event.key==='Escape'){
          event.preventDefault();
          closeAllSelectMenus({restoreFocus:true});
        }
      });
      select.addEventListener('change',sync);
      select.form?.addEventListener('reset',()=>setTimeout(sync));
      new MutationObserver(sync).observe(select,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','selected','label','value']});
      sync();
    });
  }
  window.BluePeakSelects={createSelectMenuManager,closeAll:closeAllSelectMenus,getOpenCount:()=>selectMenuManager.getOpenCount(),syncSelect,syncSelects};
  window.BluePeakUI=Object.assign(window.BluePeakUI||{},{syncSelect,syncSelects});
  function initialize(){initializeTheme();initializePasswords();initializeSelects();new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{if(node.nodeType===1){initializePasswords(node);initializeSelects(node)}}))).observe(document.body,{childList:true,subtree:true})}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialize,{once:true});else initialize();
  function searchInput(){return q('#users-search')||q('#search')||q('.search input')||q('input[type=search]')}
  function isPaletteActive(){return Boolean(window.BPCommandPalette||window.BluePeakPalette||q('.bp-palette'))}
  function isPaletteOpen(){return Boolean(window.BPCommandPalette?.isOpen?.()||q('.bp-palette.is-open, .bp-palette:not([hidden])'))}
  document.addEventListener('keydown',event=>{if(event.key==null)return;const key=event.key.toLowerCase();if((event.ctrlKey||event.metaKey)&&key==='k'){if(event.defaultPrevented||isPaletteActive())return;const search=searchInput();if(search){event.preventDefault();search.focus();search.select?.()}return}if(event.key==='/'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!isPaletteOpen()&&!['INPUT','TEXTAREA','SELECT','BUTTON'].includes(document.activeElement?.tagName)&&!document.activeElement?.closest('[role="dialog"],[role="listbox"]')){const search=searchInput();if(search&&search.offsetParent!==null){event.preventDefault();search.focus()}}if(event.key==='Escape'&&!event.defaultPrevented&&!q('dialog[open]')&&!isPaletteOpen()){const search=searchInput();if(search?.value){search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));search.blur()}}});
})();
